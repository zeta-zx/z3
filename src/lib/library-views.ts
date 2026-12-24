import type { Song, Thumbnail } from './schema';

export type LibrarySort = 'library' | 'title' | 'artist' | 'longest';
export type SmartLibraryView = {
    id: string; name: string; filter: string; sort: LibrarySort; offline: boolean; favourites: boolean;
};
type Entry = { song: Song; title: string; artist: string; search: string };
export type LibraryGroup = { key: string; title: string; subtitle: string; thumbnails: Thumbnail[]; tracks: Song[]; search: string };

const lookupText = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase().trim();
const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function indexLibrary(tracks: Iterable<Song>) {
    const entries: Entry[] = [];
    const albums = new Map<string, LibraryGroup>();
    const artists = new Map<string, LibraryGroup>();
    const seen = new Set<string>();

    function collect(groups: Map<string, LibraryGroup>, key: string, title: string, subtitle: string, thumbnails: Thumbnail[], song: Song) {
        const existing = groups.get(key);
        if (existing) existing.tracks.push(song);
        else groups.set(key, { key, title, subtitle, thumbnails, tracks: [song], search: lookupText(`${title} ${subtitle}`) });
    }

    for (const song of tracks) {
        if (seen.has(song.id)) continue;
        seen.add(song.id);
        const names = song.artists.map(({ name }) => name).filter(Boolean);
        const artist = names.join(', ');
        const album = song.album;
        entries.push({ song, title: song.title, artist, search: lookupText(`${song.title} ${artist} ${album?.title ?? ''}`) });
        if (album?.title) {
            const albumArtist = album.artists?.map(({ name }) => name).filter(Boolean).join(', ') || artist;
            const key = album.id || lookupText(`${album.title}\u0000${albumArtist}`);
            collect(albums, key, album.title, albumArtist, album.thumbnails?.length ? album.thumbnails : song.thumbnails, song);
        }
        const owners = new Set<string>();
        for (const entry of song.artists) {
            const key = lookupText(entry.name);
            if (!key || owners.has(key)) continue;
            owners.add(key);
            collect(artists, key, entry.name, '', entry.thumbnails?.length ? entry.thumbnails : song.thumbnails, song);
        }
    }
    const sortedGroups = (items: Map<string, LibraryGroup>) => [...items.values()].sort((a, b) => order.compare(a.title, b.title));
    return { entries, albums: sortedGroups(albums), artists: sortedGroups(artists) };
}

const matches = (haystack: string, filter: string[]) => filter.every(word => haystack.includes(word));
const words = (filter: string) => lookupText(filter).split(/\s+/u).filter(Boolean);

export function filterLibrary(entries: Entry[], filter: string, sort: LibrarySort, downloaded = false, ids?: ReadonlySet<string>) {
    const parts = words(filter);
    const results = entries.filter(({ song, search }) => (!downloaded || song.isDownloaded) &&
        (!ids || ids.has(song.id)) && matches(search, parts));
    if (sort === 'title') results.sort((a, b) => order.compare(a.title, b.title));
    if (sort === 'artist') results.sort((a, b) => order.compare(a.artist, b.artist) || order.compare(a.title, b.title));
    if (sort === 'longest') results.sort((a, b) => (b.song.duration || 0) - (a.song.duration || 0));
    return results.map(({ song }) => song);
}

export function filterLibraryGroups(groups: LibraryGroup[], filter: string) {
    const parts = words(filter);
    return groups.filter(group => matches(group.search, parts));
}

export function parseSmartLibraryViews(raw: string | null): SmartLibraryView[] {
    try {
        const value: unknown = JSON.parse(raw ?? '[]');
        if (!Array.isArray(value)) return [];
        const seen = new Set<string>();
        return value.flatMap((item): SmartLibraryView[] => {
            if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !/^[\w-]{1,64}$/.test(item.id)
                || seen.has(item.id) || typeof item.name !== 'string' || !item.name.trim() || typeof item.filter !== 'string'
                || !['library', 'title', 'artist', 'longest'].includes(item.sort)) return [];
            seen.add(item.id);
            return [{
                id: item.id, name: item.name.trim().slice(0, 48), filter: item.filter.slice(0, 160), sort: item.sort,
                offline: item.offline === true, favourites: item.favourites === true,
            }];
        }).slice(0, 24);
    } catch { return []; }
}
