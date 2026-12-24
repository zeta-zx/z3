import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExportifyCsv } from '../src/lib/playlist-import.ts';
import { fetchSpotifyPlaylist, resolveSpotifyTracks } from '../src/lib/spotify-playlist-import.ts';

test('parses Exportify rows with quoted commas, quotes, and multiple artists', () => {
    const csv = [
        '\uFEFFTrack URI,Track Name,Album Name,Artist Name(s),Duration (ms)',
        '"spotify:track:1","Song, with comma","The ""Best"" Album","First Artist; Second Artist",215432',
    ].join('\r\n');

    assert.deepEqual(parseExportifyCsv(csv), [{
        title: 'Song, with comma',
        artists: ['First Artist', 'Second Artist'],
        album: 'The "Best" Album',
        uri: 'spotify:track:1',
        durationSeconds: 215,
    }]);
});

test('ignores blank rows and skips rows without track metadata', () => {
    const csv = [
        'Track Name,Artist Name(s),Album Name',
        ',,',
        'A Song,An Artist,An Album',
        '',
    ].join('\n');

    assert.deepEqual(parseExportifyCsv(csv), [{
        title: 'A Song',
        artists: ['An Artist'],
        album: 'An Album',
        uri: '',
        durationSeconds: 0,
    }]);
});

test('rejects CSV files without the Exportify track columns', () => {
    assert.throws(() => parseExportifyCsv('Name,Artists\nSong,Artist'), /Track Name or Artist Name/);
    assert.throws(() => parseExportifyCsv('Track Name,Artist Name(s)\n"Song,Artist'), /unterminated quoted field/);
});

const playlistId = '2u0r88gG2U07c45fUP6GHG';
const uri = `spotify:playlist:${playlistId}`;
const url = `https://open.spotify.com/playlist/${playlistId}`;
const spotifyTrack = (index) => ({
    uri: `spotify:track:${String(index).padStart(22, '0')}`,
    name: `Fixture ${index}`,
    artists: { items: [{ profile: { name: 'Fixture Artist' } }] },
    albumOfTrack: { name: 'Fixture Album' },
    duration: { totalMilliseconds: 180000 },
});
const encodePage = (count, totalCount = count) => {
    const items = Array.from({ length: count }, (_, index) => ({ itemV2: { data: spotifyTrack(index) } }));
    const state = { entities: { items: { [uri]: { name: 'Fixtures', content: { items, totalCount } } } } };
    return `<script type="text/plain" id="initialState">${Buffer.from(JSON.stringify(state)).toString('base64')}</script>`;
};

test('imports more than thirty Spotify tracks in playlist order', async () => {
    const { name, tracks, skipped } = await fetchSpotifyPlaylist(`${url}?si=example`, async () => encodePage(36));
    assert.equal(name, 'Fixtures');
    assert.equal(skipped, 0);
    const { songs, skipped: unmatched } = await resolveSpotifyTracks(tracks, async (query) => {
        const index = Number(query.match(/Fixture (\d+)/)[1]);
        return [{
            id: `yt:${String(index).padStart(11, '0')}`, title: `Fixture ${index}`,
            artists: [{ name: 'Fixture Artist', thumbnails: [] }],
            album: null, duration: 180, thumbnails: [], isDownloaded: false,
        }];
    });
    assert.equal(unmatched, 0);
    assert.deepEqual(songs.map((song) => song.title), tracks.map((track) => track.title));
});

test('reports a truncated public playlist instead of accepting an incomplete embed', async () => {
    await assert.rejects(
        fetchSpotifyPlaylist(url, async (page) => page.includes('/embed/') ? '' : encodePage(15, 36)),
        /only 15 of 36 entries/,
    );
    await assert.rejects(fetchSpotifyPlaylist(`https://example.com/playlist/${playlistId}`, async () => assert.fail()), /public Spotify/);
});

test('matches equivalent remaster titles and skips unrelated artists or edits', async () => {
    const [track] = parseExportifyCsv('Track Name,Artist Name(s),Duration (ms)\nTitle - 2012 Remaster,Test Artist,180000');
    const song = (id, title, name) => ({
        id: `yt:${id}`, title, artists: [{ name, thumbnails: [] }], album: null, thumbnails: [], duration: 180, isDownloaded: false,
    });
    const { songs } = await resolveSpotifyTracks([track], async () => [
        song('example0001', 'Title', 'Wrong Artist'),
        song('example0002', 'Title (Sped Up)', 'Test Artist'),
        song('example0003', 'Test Artist - Title (Official Video)', 'Test Artist'),
    ]);
    assert.deepEqual(songs.map(({ id }) => id), ['yt:example0003']);
});

test('uses a shorter search when the provider adds a second set of credits', async () => {
    const [track] = parseExportifyCsv('Track Name,Artist Name(s)\nTitle (with Another Artist),Test Artist; Another Artist');
    const queries = [];
    const { songs } = await resolveSpotifyTracks([track], async (query) => {
        queries.push(query);
        return query === 'Title Test Artist' ? [{
            id: 'yt:example0001', title: 'Title (with Another Artist) (feat. Another Artist)',
            artists: [{ name: 'Test Artist', thumbnails: [] }], album: null, duration: 180, thumbnails: [], isDownloaded: false,
        }] : [];
    });
    assert.equal(songs.length, 1);
    assert.deepEqual(queries, ['Title (with Another Artist) Test Artist', 'Title Test Artist']);
});
