import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLiveRadio, parseStations, parseStationUrl, resolveStation, stationStream, stationTrack } from '../src/lib/live-radio.ts';

const server = (pages) => async (url) => {
    if (!pages[url]) throw new Error('404');
    return pages[url];
};
const mp3 = { type: 'audio/mpeg', name: ' Night FM ' };

test('a direct stream keeps its URL and uses the station name it announces', async () => {
    const station = await resolveStation('radio.example/live.mp3', server({ 'https://radio.example/live.mp3': mp3 }));
    assert.deepEqual(station, { url: 'https://radio.example/live.mp3', name: 'Night FM' });
    const track = stationTrack(station);
    assert.ok(isLiveRadio(track.id));
    assert.equal(stationStream(track.id), station.url);
    assert.equal(stationStream('yt:abcdefghijk'), undefined);
});

test('.pls and .m3u files lead to the stream inside them', async () => {
    const pages = {
        'https://radio.example/a.pls': { type: 'audio/x-scpls', text: '[playlist]\r\nFile1=http://cast.example:8000/live\r\n' },
        'https://radio.example/b.m3u': { type: 'text/plain', text: '#EXTM3U\n#EXTINF:-1,Night\nhttp://cast.example:8000/live\n' },
        'http://cast.example:8000/live': { type: 'audio/aac' },
    };
    for (const url of ['https://radio.example/a.pls', 'https://radio.example/b.m3u']) {
        assert.deepEqual(await resolveStation(url, server(pages)), { url: 'http://cast.example:8000/live', name: 'cast.example' });
    }
    await assert.rejects(resolveStation('https://radio.example/a.pls', server(pages), true), /https/);
});

test('a station website finds a stream at a common path or explains what to paste', async () => {
    const site = { 'https://night.example/': { type: 'text/html' } };
    assert.equal((await resolveStation('night.example', server({ ...site, 'https://night.example/stream': mp3 }))).url, 'https://night.example/stream');
    await assert.rejects(resolveStation('night.example', server(site)), /web page/);
});

test('HLS, non-audio links and unsafe URLs are rejected', async () => {
    await assert.rejects(resolveStation('https://x.example/a.m3u8', server({
        'https://x.example/a.m3u8': { type: 'application/vnd.apple.mpegurl', text: '#EXTM3U\n#EXT-X-VERSION:3\nseg.ts' },
    })), /HLS/);
    await assert.rejects(resolveStation('https://x.example/a.png', server({ 'https://x.example/a.png': { type: 'image/png' } })), /audio/);
    for (const url of ['', 'file:///etc/passwd', 'javascript://x', 'https://user:pass@x.example/']) assert.throws(() => parseStationUrl(url));
});

test('saved stations survive damaged entries and duplicates', () => {
    const good = { url: 'https://x.example/live', name: 'X' };
    assert.deepEqual(parseStations(JSON.stringify([good, good, null, { url: 'file:///x', name: 'Y' }, { url: 'https://y.example/' }])), [good]);
    for (const bad of [null, '{', '{}']) assert.deepEqual(parseStations(bad), []);
});
