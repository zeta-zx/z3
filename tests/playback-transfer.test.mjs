import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trackReference, resolveReference } from '../src/lib/playback-transfer.ts';

const local = { id: 'local:private-location/file.m4a', title: 'Blue Hour', artists: [{name:'Mira Vale'}], duration: 91, isDownloaded:true };
test('local references carry metadata and can only play a matched library file', () => {
    const ref = trackReference(local);
    assert.equal(ref.id, null);
    assert.ok(!JSON.stringify(ref).includes('private-location'));
    assert.equal(resolveReference(ref, () => local), local);
    assert.equal(resolveReference(ref, () => undefined), null);
    assert.equal(resolveReference({...ref,id:local.id}, () => local), null);
});
test('public tracks travel without paths, raw covers or lyrics', () => {
    const ref = trackReference({...local,id:'yt:dQw4w9WgXcQ', lyrics:'local only'});
    const song = resolveReference(ref, () => undefined);
    assert.equal(song.id,ref.id);
    assert.equal(song.isDownloaded,false);
    assert.equal(song.lyrics, undefined);
    assert.equal(resolveReference({...ref,artists:[null]}, () => undefined), null);
});
