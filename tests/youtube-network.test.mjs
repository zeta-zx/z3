import { test } from 'node:test';
import assert from 'node:assert/strict';
import { youtubeNetwork } from '../src/lib/android/youtube-network.ts';

const endpoint = 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false&alt=json';
const json = () => Response.json({ results: ['ok'] });

test('mobile catalog skips failed hosts briefly and returns to direct requests', async () => {
    let now = 100;
    const network = youtubeNetwork(() => now);
    const visited = [];
    const send = async url => {
        visited.push(url);
        if (url === endpoint && now === 100) throw Error('DNS failure');
        return json();
    };
    for (const time of [100, 101, 16000]) {
        now = time;
        assert.deepEqual(await (await network.request(endpoint, 'POST', new Headers(), send)).json(), { results: ['ok'] });
    }
    const music = endpoint.replace('www.', 'music.');
    assert.deepEqual(visited, [endpoint, music, music, endpoint]);
});

test('router login pages and unreachable Music hosts fall back to the Google API', async () => {
    const network = youtubeNetwork();
    const visited = [];
    const result = await network.request(endpoint, 'POST', new Headers(), async url => {
        const host = new URL(url).hostname;
        visited.push(host);
        if (host === 'www.youtube.com') return new Response('login', { headers: { 'Content-Type': 'text/html' } });
        if (host === 'music.youtube.com') throw Error('timeout');
        return json();
    });
    assert.equal(result.status, 200);
    assert.deepEqual(visited, ['www.youtube.com', 'music.youtube.com', 'youtubei.googleapis.com']);
});

test('all routes blocked gives a bounded failure and manual retry works immediately', async () => {
    const network = youtubeNetwork();
    let calls = 0;
    const blocked = async () => { calls++; throw Error('blocked'); };
    for (let i = 0; i < 2; i++)
        await assert.rejects(network.request(endpoint, 'POST', new Headers(), blocked), /unreachable/);
    assert.equal(calls, 4);
    network.reset();
    assert.equal((await network.request(endpoint, 'POST', new Headers(), async () => json())).status, 200);
});

test('credentials, writes and signed CDN URLs never change host or replay', async () => {
    for (const [url, header] of [[endpoint, { Cookie: 'private' }], [endpoint, { Authorization: 'private' }],
        [endpoint.replace('/search', '/like/like'), {}], ['https://test.googlevideo.com/videoplayback?sig=a%2Fb', {}]]) {
        const visited = [];
        await assert.rejects(youtubeNetwork().request(url, 'POST', new Headers(header), async target => {
            visited.push(target); throw Error('offline');
        }), /offline/);
        assert.deepEqual(visited, [url]);
    }
});

test('provider authentication, rate limits and cancellation are respected', async () => {
    for (const status of [401, 403, 429]) {
        let n = 0;
        const result = await youtubeNetwork().request(endpoint, 'POST', new Headers(), async () => {
            n++; return Response.json({ error: true }, { status });
        });
        assert.equal(result.status, status);
        assert.equal(n, 1);
    }
    await assert.rejects(youtubeNetwork().request(endpoint, 'POST', new Headers(), async () => {
        throw new DOMException('canceled', 'AbortError');
    }), { name: 'AbortError' });
});

test('player fallback takes only an identifier from the official embed page', async () => {
    const paths = [];
    const send = async url => {
        paths.push(url);
        if (new URL(url).hostname === 'www.youtube.com') throw Error('offline');
        if (url.endsWith('/embed/')) return new Response('<script src="/s/player/a112b334/abc/base.js"></script>', { headers: { 'content-type': 'text/html' } });
        return new Response('script', { headers: { 'content-type': 'text/javascript' } });
    };
    const network = youtubeNetwork();
    const get = path => network.request('https://www.youtube.com' + path, 'GET', new Headers(), send);
    assert.equal(await (await get('/iframe_api')).text(), 'player\\/a112b334\\/');
    assert.equal(await (await get('/s/player/a112b334/abc/base.js')).text(), 'script');
    assert.equal(paths[3], 'https://www.youtube-nocookie.com/s/player/a112b334/abc/base.js');
});
