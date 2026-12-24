import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterLibrary, filterLibraryGroups, indexLibrary, parseSmartLibraryViews } from '../src/lib/library-views.ts';

const artist = name => ({ name, thumbnails: [] });
const song = (id, title, name, album, duration, isDownloaded = false) => ({
    id, title, artists: [artist(name)], thumbnails: [], duration, isDownloaded,
    album: album ? { title: album, artists: [artist(name)], thumbnails: [] } : null,
});

test('the library index groups and searches saved songs, without adding duplicate tracks', () => {
    const first = song('first', 'Café Neon', 'Soft Focus', 'Night Work', 183, true);
    const second = song('second', 'After Hours', 'Soft Focus', 'Night Work', 235);
    const third = song('third', 'Blue Room', 'Another Artist', 'Night Work', 105, true);
    const library = indexLibrary([first, second, third, first]);
    assert.deepEqual(library.entries.map(({ song }) => song.id), ['first', 'second', 'third']);
    assert.deepEqual(filterLibrary(library.entries, 'cafe soft', 'title'), [first]);
    assert.deepEqual(filterLibrary(library.entries, 'night', 'longest', true), [first, third]);
    assert.deepEqual(filterLibrary(library.entries, '', 'library', false, new Set(['second'])), [second]);
    assert.equal(library.albums.length, 2, 'albums sharing a title but not an artist stay separate');
    assert.deepEqual(filterLibraryGroups(library.albums, 'night focus')[0].tracks, [first, second]);
    assert.deepEqual(filterLibraryGroups(library.artists, 'focus')[0].tracks, [first, second]);
});

test('smart views survive round trips and ignore malformed or duplicate records', () => {
    const valid = { id: 'saved-1', name: ' Night mix ', filter: 'night', sort: 'artist', offline: true, favourites: false };
    assert.deepEqual(parseSmartLibraryViews(JSON.stringify([valid, valid, null, { ...valid, id: 'saved-2', sort: 'random' }])),
        [{ ...valid, name: 'Night mix' }]);
    assert.deepEqual(parseSmartLibraryViews('bad-json'), []);
});
