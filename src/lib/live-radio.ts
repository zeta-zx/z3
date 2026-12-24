import type { Song } from './schema';

/** A radio station the listener added. `url` is the direct audio stream. */
export interface Station { url: string; name: string }

const PREFIX = 'live:';
const HTML = /^(?:text\/html|application\/xhtml\+xml)$/;
const PLAYLIST = /mpegurl|scpls|pls\+xml/;
const AUDIO = /^(?:audio\/|application\/(?:ogg|octet-stream)$|$)/;
// Common stream paths to try when someone pastes a station's website.
const STREAM_PATHS = ['/radio', '/stream', '/listen', '/live', '/radio.mp3', '/stream.mp3'];

export function isLiveRadio(id: string | null | undefined): boolean {
    return !!id?.startsWith(PREFIX);
}

export function stationStream(id: string | null | undefined): string | undefined {
    return isLiveRadio(id) ? id!.slice(PREFIX.length) : undefined;
}

export function stationTrack(station: Station): Song {
    return {
        id: PREFIX + station.url,
        title: station.name,
        artists: [],
        album: null,
        thumbnails: [],
        duration: 0,
        lyrics: null,
        isDownloaded: false,
    };
}

export function parseStationUrl(input: string, httpsOnly = false): URL {
    const text = input.trim();
    let url: URL;
    try { url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`); }
    catch { throw new Error('Enter a valid station URL.'); }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Station URLs must start with http:// or https://.');
    if (url.username || url.password) throw new Error('Station URLs with a username or password aren’t supported.');
    if (httpsOnly && url.protocol !== 'https:') throw new Error('This device only plays https:// stations.');
    url.hash = '';
    return url;
}

export interface StationResponse { type: string; name?: string; text?: string }
/** Opens a URL just far enough to describe it. `text` is only needed for playlists. */
export type StationProbe = (url: string) => Promise<StationResponse>;

export function isStationPlaylist(type: string, url: string) {
    return PLAYLIST.test(type) || (!HTML.test(type) && /\.(?:m3u8?|pls)$/i.test(new URL(url).pathname));
}

export function mediaType(header: string | null | undefined) {
    return (header ?? '').split(';')[0].trim().toLowerCase();
}

function playlistEntry(text: string): string | undefined {
    if (/^#EXT-X-/m.test(text)) throw new Error('HLS (.m3u8) stations aren’t supported. Look for the station’s MP3 or AAC stream.');
    return text.split(/\r?\n/).map((line) => line.trim().replace(/^File\d+=/i, '')).find((line) => /^https?:\/\//i.test(line));
}

/** Turn a stream, .m3u/.pls file or station website into a playable station. */
export async function resolveStation(input: string, probe: StationProbe, httpsOnly = false): Promise<Station> {
    let url = parseStationUrl(input, httpsOnly);
    let found = await probe(url.href);
    if (isStationPlaylist(found.type, url.href)) {
        const entry = playlistEntry(found.text ?? '');
        if (!entry) throw new Error('This playlist file has no station in it.');
        url = parseStationUrl(entry, httpsOnly);
        found = await probe(url.href);
    }
    if (HTML.test(found.type)) {
        const site = url;
        const tries = await Promise.allSettled(STREAM_PATHS.map(async (path) => {
            const href = new URL(path, site).href;
            const result = await probe(href);
            if (!result.type.startsWith('audio/') || isStationPlaylist(result.type, href)) throw new Error('Not a stream.');
            return { href, result };
        }));
        const match = tries.find((attempt) => attempt.status === 'fulfilled');
        if (!match) throw new Error('That’s a web page, not a stream. Paste the station’s direct stream link.');
        url = new URL(match.value.href);
        found = match.value.result;
    }
    if (!AUDIO.test(found.type)) throw new Error('This link isn’t an audio stream.');
    const name = found.name?.trim().slice(0, 80);
    return { url: url.href, name: name || url.hostname.replace(/^www\./, '') };
}

export function parseStations(saved: string | null): Station[] {
    let list: unknown;
    try { list = JSON.parse(saved ?? '[]'); } catch { return []; }
    if (!Array.isArray(list)) return [];
    const stations = new Map<string, Station>();
    for (const item of list) {
        if (typeof item?.url !== 'string' || typeof item.name !== 'string' || !item.name.trim()) continue;
        try { stations.set(item.url, { url: parseStationUrl(item.url).href, name: item.name.trim().slice(0, 80) }); }
        catch { /* skip a damaged entry */ }
    }
    return [...stations.values()];
}
