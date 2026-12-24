import { musicText, splitArtistCredits } from './music-metadata.ts';
import type { ExportifyTrack } from './playlist-import.ts';
import type { Song } from './schema.ts';

const MAX_TRACKS = 500;
const SPOTIFY_HOST = 'open.spotify.com';

interface SpotifyTrack {
    uri?: string;
    name?: string;
    artists?: { items?: { profile?: { name?: string } }[] };
    albumOfTrack?: { name?: string };
    duration?: { totalMilliseconds?: number };
}

interface PlaylistPage {
    name?: string;
    rows: (ExportifyTrack | null)[];
    total: number;
}

export function spotifyPlaylistId(value: string): string {
    let url: URL;
    try { url = new URL(value.trim()); }
    catch { throw new Error('Enter a public Spotify playlist link.'); }
    const match = url.pathname.match(/^\/(?:intl-[\w-]+\/|embed\/)?playlist\/([a-z\d]{22})\/?$/i);
    if (url.protocol !== 'https:' || url.host !== SPOTIFY_HOST || !match) {
        throw new Error('Enter a public Spotify playlist link.');
    }
    return match[1];
}

function scriptJson(html: string, id: string) {
    const script = html.match(new RegExp(`<script\\s+[^>]*\\bid=["']${id}["'][^>]*>([^<]*)</script>`, 'i'))?.[1]?.trim();
    if (!script) return null;
    try {
        const json = script.startsWith('{') ? script : new TextDecoder().decode(Uint8Array.from(atob(script), (char) => char.charCodeAt(0)));
        return JSON.parse(json);
    } catch { return null; }
}

function trackMetadata(uri: unknown, title: unknown, artists: (string | undefined)[], album: unknown, duration: unknown): ExportifyTrack | null {
    if (typeof uri !== 'string' || !/^spotify:track:[a-z\d]{22}$/i.test(uri) || typeof title !== 'string' || !title.trim()) return null;
    const names = artists.flatMap((name) => typeof name === 'string' && name.trim() ? [musicText(name.trim())] : []);
    if (!names.length) return null;
    return {
        uri, title: musicText(title.trim()), artists: names,
        album: typeof album === 'string' ? musicText(album) : '',
        durationSeconds: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? Math.round(duration / 1000) : 0,
    };
}

function publicPage(html: string, uri: string): PlaylistPage | null {
    const playlist = scriptJson(html, 'initialState')?.entities?.items?.[uri];
    const items = playlist?.content?.items;
    if (!Array.isArray(items)) return null;
    const rows = items.map((item) => {
        const track: SpotifyTrack | undefined = item?.itemV2?.data;
        const artists = Array.isArray(track?.artists?.items) ? track.artists.items.map((artist) => artist?.profile?.name) : [];
        return track ? trackMetadata(track.uri, track.name, artists,
            track.albumOfTrack?.name, track.duration?.totalMilliseconds) : null;
    });
    const total = Number(playlist.content.totalCount);
    return { name: playlist.name, rows, total: Number.isSafeInteger(total) ? Math.max(total, rows.length) : rows.length };
}

function embedPage(html: string, uri: string): PlaylistPage | null {
    const entity = scriptJson(html, '__NEXT_DATA__')?.props?.pageProps?.state?.data?.entity;
    if (entity?.uri !== uri || !Array.isArray(entity.trackList)) return null;
    const rows = entity.trackList.map((track: { uri?: string; title?: string; subtitle?: string; duration?: number } | null) =>
        trackMetadata(track?.uri, track?.title, typeof track?.subtitle === 'string' ? track.subtitle.split(/,\s+/) : [], '', track?.duration));
    return { name: entity.name, rows, total: rows.length };
}

async function fetchPage(url: string): Promise<string> {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`Spotify returned HTTP ${response.status}.`);
    return response.text();
}

export async function fetchSpotifyPlaylist(url: string, getPage = fetchPage) {
    const id = spotifyPlaylistId(url);
    const uri = `spotify:playlist:${id}`;
    const page = await getPage(`https://${SPOTIFY_HOST}/playlist/${id}`).then((html) => publicPage(html, uri)).catch(() => null);
    let data = page;
    if (!page || page.rows.length < Math.min(page.total, MAX_TRACKS) || !page.rows.some(Boolean)) {
        const embed = await getPage(`https://${SPOTIFY_HOST}/embed/playlist/${id}`).then((html) => embedPage(html, uri)).catch(() => null);
        if (embed && (!page || embed.rows.length >= page.rows.length)) data = embed;
    }
    if (!data || !data.rows.some(Boolean)) {
        throw new Error('Could not read this Spotify playlist. Check that the link is public, or import its Exportify CSV.');
    }
    const total = Math.max(data.total, page?.total ?? 0);
    if (data.rows.length < Math.min(total, MAX_TRACKS)) {
        throw new Error(`Spotify shared only ${data.rows.length} of ${total} entries. Import its Exportify CSV to get the full playlist.`);
    }
    const tracks = data.rows.slice(0, MAX_TRACKS).filter((track): track is ExportifyTrack => track !== null);
    return { name: typeof data.name === 'string' && data.name.trim() ? musicText(data.name).trim() : 'Spotify playlist',
        tracks, skipped: total - tracks.length };
}

const normalized = (value: string) => value.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function cleanTitle(value: string): string {
    return value
        .replace(/(?:\s*[([]\s*(?:(?:official\s+)?(?:music\s+)?(?:video|audio)|lyrics?|visuali[sz]er|(?:feat\.?|ft\.?|with)\s+[^)\]]+)[)\]])+\s*$/i, '')
        .replace(/\s+[-–—]\s+(?:single version|album version|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?)\s*$/i, '')
        .trim();
}

function findMatch(track: ExportifyTrack, candidates: Song[]): Song | undefined {
    const title = normalized(cleanTitle(track.title));
    const exactTitle = normalized(track.title);
    if (!title) return undefined;
    const artists = new Set(track.artists.map(normalized).filter(Boolean));
    let best: Song | undefined;
    let bestScore = 0;
    for (const song of candidates) {
        if (!/^yt:[\w-]{11}$/.test(song.id)) continue;
        const credits = new Set(splitArtistCredits(song.artists).map(({ name }) => normalized(name.replace(/\s+-\s+Topic$/i, ''))));
        const matchesArtist = [...artists].filter((artist) => credits.has(artist)).length;
        if (!matchesArtist) continue;
        const candidate = cleanTitle(song.title);
        const titleParts = candidate.split(/\s+[-–—]\s+/);
        if (titleParts.length > 1 && artists.has(normalized(titleParts[0]))) titleParts.shift();
        if (titleParts.length > 1 && artists.has(normalized(titleParts.at(-1)!))) titleParts.pop();
        if (normalized(titleParts.join(' ')) !== title) continue;
        const difference = track.durationSeconds && song.duration ? Math.abs(track.durationSeconds - song.duration) : 0;
        if (difference > Math.max(25, track.durationSeconds * 0.2)) continue;
        const albumMatch = track.album && normalized(song.album?.title ?? '') === normalized(track.album);
        const score = 30 + matchesArtist * 2 + (normalized(song.title) === exactTitle ? 4 : 0) + (albumMatch ? 3 : 0) - difference / 5;
        if (score > bestScore) { best = song; bestScore = score; }
    }
    return best;
}

export async function resolveSpotifyTracks(tracks: ExportifyTrack[], search: (query: string) => Promise<Song[]>) {
    const selected = tracks.slice(0, MAX_TRACKS);
    const cache = new Map<string, Promise<Song | undefined>>();
    const matches = new Array<Song | undefined>(selected.length);
    let next = 0;
    async function match(track: ExportifyTrack) {
        const title = cleanTitle(track.title);
        const query = `${track.title} ${track.artists[0]}`;
        const initial = await search(query).catch(() => []);
        const found = findMatch(track, initial);
        if (found) return found;
        const fallback = `${title} ${title !== track.title ? track.artists[0] : track.artists[1] ?? track.artists[0]}`;
        return fallback !== query ? findMatch(track, await search(fallback).catch(() => [])) : undefined;
    }
    await Promise.all(Array.from({ length: Math.min(4, selected.length) }, async () => {
        while (next < selected.length) {
            const index = next++;
            const track = selected[index];
            const key = track.uri || JSON.stringify(track);
            let pending = cache.get(key);
            if (!pending) {
                pending = match(track);
                cache.set(key, pending);
            }
            matches[index] = await pending;
        }
    }));
    const byId = new Map<string, Song>();
    for (const song of matches) if (song && !byId.has(song.id)) byId.set(song.id, song);
    if (!byId.size) throw new Error('No Spotify tracks could be matched to YouTube Music. Check your connection and try again.');
    return { songs: [...byId.values()], skipped: tracks.length - byId.size };
}
