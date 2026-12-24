import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClientUser } from '@xhayper/discord-rpc';
import { listeningActivity } from '../src/lib/discord-presence.ts';

test('Zeta listening activity includes art, metadata and both progress timestamps', () => {
    const activity = listeningActivity({
        title: 'Nightwork', artist: 'Soft Focus', album: 'Glassworks', cover: 'https://example.com/cover.png',
        duration: 185, position: 52, now: 500_000,
    });
    assert.equal(activity.name, 'Nightwork');
    assert.equal(activity.type, 2);
    assert.equal(activity.statusDisplayType, 0);
    assert.equal(activity.details, 'Nightwork');
    assert.equal(activity.state, 'Soft Focus');
    assert.equal(activity.largeImageKey, 'https://example.com/cover.png');
    assert.equal(activity.startTimestamp, 448_000);
    assert.equal(activity.endTimestamp, 633_000);
});

test('live streams and unknown durations avoid artificial countdowns and local cover URLs', () => {
    for (const options of [{ live: true, duration: 180 }, { duration: Number.NaN }]) {
        const activity = listeningActivity({ title: 'Station', artist: '', cover: 'file:///cover.png', position: 98, now: 500_000, ...options });
        assert.equal(activity.largeImageKey, 'zeta');
        assert.equal(activity.startTimestamp, undefined);
        assert.equal(activity.endTimestamp, undefined);
    }
});

test('desktop Discord IPC shows the song as the listening label, external art and progress range', async () => {
    const cover = 'https://example.com/cover.png';
    const activity = listeningActivity({
        title: 'Nightwork', artist: 'Soft Focus', cover, duration: 185, position: 52, now: 500_000,
    });
    await ClientUser.prototype.setActivity.call({ client: {
        request: async (command, { activity: payload }) => {
            assert.equal(command, 'SET_ACTIVITY');
            assert.equal(payload.name, 'Nightwork');
            assert.equal(payload.type, 2);
            assert.equal(payload.status_display_type, 0);
            assert.equal(payload.assets.large_image, cover);
            assert.deepEqual(payload.timestamps, { start: 448_000, end: 633_000 });
            return { data: payload };
        },
    } }, activity);
});
