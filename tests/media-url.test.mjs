import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trustedAudioUrl, mediaByteRange } from '../electron/lib/media-url.ts';

test('only HTTPS audio on a YouTube media host can receive a streaming grant', () => {
    const source = 'https://r1.googlevideo.com/videoplayback?itag=140';
    assert.equal(trustedAudioUrl(source, 'audio/mp4').href, source);
    for (const url of ['https://example.com/videoplayback', 'https://googlevideo.com.example.com/videoplayback',
        'https://a.googlevideo.com:9876/videoplayback', 'http://r1.googlevideo.com/videoplayback',
        'https://x@r1.googlevideo.com/videoplayback', 'https://r1.googlevideo.com/other']) {
        assert.equal(trustedAudioUrl(url, 'audio/webm'), null);
    }
    assert.equal(trustedAudioUrl(source, 'text/html'), null);
    assert.equal(trustedAudioUrl(source, 'audio/mp4;\r\nx: 123'), null);
});

test('media seeking handles open, bounded and suffix ranges and rejects invalid ranges', () => {
    const range = (value) => mediaByteRange(value, 1000);
    assert.deepEqual(range(null), { start: 0, end: 999 });
    assert.deepEqual(range('bytes=400-'), { start: 400, end: 999 });
    assert.deepEqual(range('bytes=10-20'), { start: 10, end: 20 });
    assert.deepEqual(range('bytes=-128'), { start: 872, end: 999 });
    assert.deepEqual(range('bytes=700-2048'), { start: 700, end: 999 });
    for (const value of ['bytes=0-1,5-6', 'bytes=-', 'bytes=x-100', 'bytes=-0', 'bytes=120-90', 'bytes=1000-']) {
        assert.equal(range(value), null);
    }
});
