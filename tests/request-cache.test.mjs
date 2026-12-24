import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestCache } from '../src/lib/request-cache.ts';

test('typing a query and submitting it share work, and a repeat uses the completed result', async () => {
    let now = 0;
    const get = requestCache(100, 2, () => now);
    let requests = 0;
    const load = async () => ++requests;
    const first = get('yt:mira vale', load);
    assert.equal(get('yt:mira vale', load), first);
    assert.equal(await first, 1);
    assert.equal(await get('yt:mira vale', load), 1);
    now = 105;
    assert.equal(await get('yt:mira vale', load), 2);
});

test('a failed lookup is not cached and providers keep separate keys', async () => {
    const get = requestCache(100);
    await assert.rejects(get('yt:blue hour', async () => { throw new Error('offline'); }), /offline/);
    assert.equal(await get('yt:blue hour', async () => 'YouTube'), 'YouTube');
    assert.equal(await get('js:blue hour', async () => 'JioSaavn'), 'JioSaavn');
});
