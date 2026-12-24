import assert from 'node:assert/strict';
import { test } from 'node:test';
import { airplayShare, airplayShareStream, airplayStop } from '../electron/lib/airplay.ts';

test('the AirPlay audio share serves byte ranges only on its private URL', async () => {
    const bytes = Uint8Array.from({ length: 100 }, (_, i) => i);
    const url = await airplayShare(bytes, 'audio/mp4');
    try {
        assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]{36}$/);

        const whole = await fetch(url);
        assert.equal(whole.status, 200);
        assert.equal(whole.headers.get('content-type'), 'audio/mp4');
        assert.deepEqual(new Uint8Array(await whole.arrayBuffer()), bytes);

        const range = await fetch(url, { headers: { Range: 'bytes=10-19' } });
        assert.equal(range.status, 206);
        assert.equal(range.headers.get('content-range'), 'bytes 10-19/100');
        assert.deepEqual([...new Uint8Array(await range.arrayBuffer())], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);

        // An end past the file is clamped instead of producing a bad length.
        const tail = await fetch(url, { headers: { Range: 'bytes=95-500' } });
        assert.equal(tail.status, 206);
        assert.equal(tail.headers.get('content-range'), 'bytes 95-99/100');
        assert.equal((await tail.arrayBuffer()).byteLength, 5);

        const outside = await fetch(url, { headers: { Range: 'bytes=200-' } });
        assert.equal(outside.status, 416);
        assert.equal(outside.headers.get('content-range'), 'bytes */100');
        await outside.arrayBuffer();

        const guessed = await fetch(new URL('/song', url));
        assert.equal(guessed.status, 404);
        await guessed.arrayBuffer();
    } finally {
        await airplayStop();
    }
    await assert.rejects(fetch(url));
});

test('sharing an empty song fails clearly', async () => {
    await assert.rejects(airplayShare(new Uint8Array(), 'audio/mp4'), /no audio to share/);
});

test('AirPlay forwards range requests for progressive audio only through a media grant', async () => {
    const grant = 'zeta-media://audio/12345678-1234-1234-1234-123456789abc';
    const calls = [];
    const serve = async (request) => {
        calls.push([request.url, request.method, request.headers.get('range')]);
        if (request.method === 'HEAD') return new Response(null, { headers: { 'Content-Length': '8' } });
        return new Response(Uint8Array.of(3, 4), {
            status: 206, headers: { 'Content-Range': 'bytes 3-4/8' },
        });
    };
    await assert.rejects(airplayShareStream('https://example.org', serve), /Invalid audio grant/);
    const url = await airplayShareStream(grant, serve);
    try {
        const head = await fetch(url, { method: 'HEAD' });
        assert.equal(head.headers.get('content-length'), '8');
        const range = await fetch(url, { headers: { Range: 'bytes=3-4' } });
        assert.equal(range.status, 206);
        assert.equal(range.headers.get('content-range'), 'bytes 3-4/8');
        assert.deepEqual([...new Uint8Array(await range.arrayBuffer())], [3, 4]);
        assert.equal((await fetch(url, { method: 'POST' })).status, 405);
        assert.equal((await fetch(new URL('/other', url))).status, 404);
        assert.deepEqual(calls, [[grant, 'HEAD', null], [grant, 'GET', 'bytes=3-4']]);
    } finally {
        await airplayStop();
    }
});
