import type { Song } from './schema';
import { isPublicTrackId } from './track-links.ts';

export type TransferKind = 'playback' | 'queue';
export const TRANSFER_LIMIT = 20;
type TrackReference = { id: string | null; title: string; artists: string[]; duration: number };

export function trackReference(song: Song): TrackReference {
    return {
        id: isPublicTrackId(song.id) ? song.id : null,
        title: song.title.slice(0, 160),
        artists: song.artists.slice(0, 4).map(({ name }) => name.slice(0, 60)),
        duration: Math.round(Math.max(0, song.duration || 0)),
    };
}

/** A local file may only be resolved through the receiving device's own library. */
export function resolveReference(value: unknown, findLocal: (song: Song) => Song | undefined): Song | null {
    if (!value || typeof value !== 'object') return null;
    const r = value as Partial<TrackReference>;
    if (r.id !== null && (typeof r.id !== 'string' || !isPublicTrackId(r.id))) return null;
    if (typeof r.title !== 'string' || !r.title || r.title.length > 160 || !Array.isArray(r.artists)
        || r.artists.length > 4 || !r.artists.every(a => typeof a === 'string' && a.length <= 60)) return null;
    const song: Song = {
        id: r.id ?? '', title: r.title, artists: r.artists.map(name => ({ name, thumbnails: [] })),
        album: null, thumbnails: [], isDownloaded: false,
        duration: typeof r.duration === 'number' && Number.isFinite(r.duration) ? Math.max(0, r.duration) : 0,
    };
    if (r.id?.startsWith('yt:')) song.thumbnails.push({ url: `https://i.ytimg.com/vi/${r.id.slice(3)}/hqdefault.jpg` });
    return findLocal(song) ?? (r.id ? song : null);
}
