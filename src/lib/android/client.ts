import { isAndroid, isIOS } from '../platform';
import { Capacitor, CapacitorHttp, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { anameCatalogUrl, anameLink, parseAnamePage } from '../aname';
import { isStationPlaylist, mediaType, parseStationUrl, resolveStation, type StationResponse } from '../live-radio';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { FileTransfer } from '@capacitor/file-transfer';
import type { NearbyEndpoint } from '../nearby-pairing';
import type { Routes } from '../../../electron/main';
import type { Library, Song, Stream } from '../schema';
import { androidStorage as storage, MUSIC_PATH, rememberSong, requirePlaylist, type StoredSong } from './storage';
import * as providers from './providers';
import { androidScrobbling } from './scrobbling';
import { isPublicTrackId } from '../track-links';
import { getStreamingQuality, isAudioQuality, type AudioQuality } from '../audio-quality';

type LocatedSong = StoredSong & { directory: Directory };
const rangedDownload = registerPlugin<{
    download(options: { url: string; path: string; size: number; ticket?: string; userAgent?: string }): Promise<void>;
    addListener(event: 'playable', callback: (data: { ticket: string }) => void): Promise<PluginListenerHandle>;
}>('ZetaMediaDownload');
const nearby = registerPlugin<{
    listen(): Promise<NearbyEndpoint>;
    receive(): Promise<{ packets: string[] }>;
    close(): Promise<void>;
    send(options: { addresses: string[]; port: number; packet: string }): Promise<void>;
}>('ZetaNearby');
const downloads = new Map<string, Promise<LocatedSong>>();
const temporary = new Map<string, LocatedSong>();
// A completed cache file survives process death until Android or the user clears
// it. Partial downloads never qualify. Include quality in new cache filenames.
const cachedFormats = [
    ['m4a', 'audio/mp4'], ['webm', 'audio/webm'], ['mp4', 'video/mp4'],
] as const;

async function cachedAudio(id: string, quality: AudioQuality) {
    const base = `${MUSIC_PATH}/audio/${encodeURIComponent(id)}.${quality}.`;
    const previous = temporary.get(id);
    const candidates = cachedFormats.map(([ext, mimetype]) => ({ file: base + ext, mimetype }));
    if (previous?.file?.startsWith(base)) candidates.sort((a, b) => Number(b.file === previous.file) - Number(a.file === previous.file));
    for (const candidate of candidates) {
        try {
            const info = await Filesystem.stat({ directory: Directory.Cache, path: candidate.file });
            if (info.type === 'file' && info.size > 0) return candidate;
        } catch (error) {
            if ((error as { code?: string }).code !== 'OS-PLUG-FILE-0008') throw error;
        }
    }
}

const files = registerPlugin<{ importAudio(): Promise<{ songs: StoredSong[] }> }>('ZetaFiles');
const onlineBridge = registerPlugin<{
    addListener(eventName: 'onlineSearch', listenerFunc: (request: { requestId: string; query: string }) => void): Promise<PluginListenerHandle>;
    addListener(eventName: 'onlineResolve', listenerFunc: (request: { requestId: string; mediaId: string }) => void): Promise<PluginListenerHandle>;
    setOnlineBridgeReady(options: { ready: boolean }): Promise<void>;
    completeOnlineRequest(options: { requestId: string; result: string }): Promise<void>;
    failOnlineRequest(options: { requestId: string; error: string }): Promise<void>;
}>('ZetaPlayer');
const unsupported = async (): Promise<never> => { throw new Error('This feature is available in the desktop app.'); };
const noop = async () => {};

const songCache = new Map<string, Song>();
function cacheSongs(songs: Song[]) {
    for (const song of songs) songCache.set(song.id, song);
    return songs;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

async function reportOnlineRequestError(requestId: string, error: unknown) {
    const message = errorMessage(error);
    try {
        await onlineBridge.failOnlineRequest({ requestId, error: message });
    } catch (bridgeError) {
        console.error('[android-auto] Could not report an online request failure:', bridgeError);
    }
}

const onlineBridgeListeners = isAndroid ? Promise.all([
    onlineBridge.addListener('onlineSearch', async ({ requestId, query }) => {
        try {
            const results = await Promise.allSettled([
                providers.search(query, 'yt'),
                providers.search(query, 'js'),
            ]);
            const available = results.flatMap((result) => {
                if (result.status === 'fulfilled') return result.value;
                console.warn('[android-auto] One online music provider search failed:', result.reason);
                return [];
            });
            if (!available.length) {
                const failures = results
                    .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
                    .map((result) => errorMessage(result.reason));
                throw new Error(`Online search failed: ${failures.join('; ')}`);
            }
            const songs = cacheSongs([...new Map(available.map((song) => [song.id, song])).values()]);
            await onlineBridge.completeOnlineRequest({ requestId, result: JSON.stringify(songs) });
        } catch (error) {
            await reportOnlineRequestError(requestId, error);
        }
    }),
    onlineBridge.addListener('onlineResolve', async ({ requestId, mediaId }) => {
        try {
            const stored = await download(mediaId, undefined, false, getStreamingQuality());
            const { uri } = await Filesystem.getUri({ directory: stored.directory, path: stored.file! });
            await onlineBridge.completeOnlineRequest({ requestId, result: JSON.stringify({ url: uri }) });
        } catch (error) {
            await reportOnlineRequestError(requestId, error);
        }
    }),
]).then(async (handles) => {
    await onlineBridge.setOnlineBridgeReady({ ready: true });
    return handles;
}).catch((error) => {
    console.error('[android-auto] Could not initialize online music support:', error);
    void onlineBridge.setOnlineBridgeReady({ ready: false }).catch((bridgeError) => {
        console.error('[android-auto] Could not disable the unavailable online music bridge:', bridgeError);
    });
    return [] as PluginListenerHandle[];
}) : undefined;

void onlineBridgeListeners;

async function library(): Promise<Library> {
    const data = await storage.snapshot();
    // Imported files and explicit downloads also appear outside playlists.
    return {
        playlists: [...data.playlists, {
            id: 'downloads', name: 'Downloads', isProtected: true, createdAt: 0,
            tracks: Object.values(data.songs).filter((s) => s.file).map((s) => s.song),
        }],
        path: 'On this device',
    };
}

async function download(id: string, track?: Song, save = true, quality: AudioQuality = 'best', onPlayable?: (uri: string, mimetype: string) => void): Promise<LocatedSong> {
    if (!isAudioQuality(quality)) throw new Error('Invalid audio quality.');
    const requestKey = save ? `saved:${id}` : `cache:${quality}:${id}`;
    const existing = downloads.get(requestKey);
    if (existing) return existing;
    const pending = (async () => {
        const stored = await storage.song(id);
        if (stored?.file) {
            try {
                await Filesystem.stat({ directory: Directory.Data, path: stored.file });
                return { ...stored, directory: Directory.Data };
            } catch (error) {
                if ((error as { code?: string }).code !== 'OS-PLUG-FILE-0008') throw error;
            }
        }
        const song = track ?? stored?.song ?? songCache.get(id);
        if (!song) throw new Error('Search for this song again before downloading it.');
        if (!save) {
            const cached = await cachedAudio(id, quality);
            if (cached) {
                const result = { ...cached, song, directory: Directory.Cache };
                temporary.set(id, result);
                return result;
            }
        }
        const directory = save ? Directory.Data : Directory.Cache;
        if (!save) await Filesystem.mkdir({ directory, path: `${MUSIC_PATH}/audio`, recursive: true }).catch((error) => {
            if (error.code !== 'OS-PLUG-FILE-0010') throw error;
        });
        let lastError: unknown;
        for await (const audio of providers.resolveAudioCandidates(id, quality)) {
            if (isIOS && audio.mimetype.includes('webm')) continue;
            const extension = audio.mimetype.includes('webm') ? 'webm' : audio.mimetype.startsWith('video/') ? 'mp4' : 'm4a';
            const path = `${MUSIC_PATH}/audio/${encodeURIComponent(id)}${save ? '' : '.' + quality}.${extension}`;
            const ticket = crypto.randomUUID();
            const temp = `${path}.${ticket}.part`;
            let listener: PluginListenerHandle | undefined;
            try {
                const destination = await Filesystem.getUri({ directory, path: temp });
                if (isAndroid && id.startsWith('yt:')) {
                    if (onPlayable) {
                        listener = await rangedDownload.addListener('playable', (event) => {
                            if (event.ticket === ticket) onPlayable(`zeta-buffer://audio/${ticket}`, audio.mimetype);
                        });
                    }
                    await rangedDownload.download({ url: audio.url, path: destination.uri, size: audio.contentLength ?? 0, ticket: onPlayable ? ticket : undefined, userAgent: navigator.userAgent });
                } else {
                    await FileTransfer.downloadFile({
                        url: audio.url, path: destination.uri,
                        headers: { 'User-Agent': navigator.userAgent, Referer: id.startsWith('yt:') ? 'https://www.youtube.com/' : 'https://www.jiosaavn.com/' },
                        connectTimeout: 10_000, readTimeout: 40_000,
                    });
                }
                if (!(await Filesystem.stat({ directory, path: temp })).size) throw new Error('The provider returned an empty audio file.');
                await Filesystem.rename({ directory, from: temp, to: path });
            } catch (error) {
                lastError = error;
                await Filesystem.deleteFile({ directory, path: temp }).catch(() => {});
                continue;
            } finally {
                await listener?.remove();
            }
            const result = { song: { ...song, isDownloaded: save }, file: path, mimetype: audio.mimetype, directory };
            if (save) await storage.edit((state) => rememberSong(state, result));
            else temporary.set(id, result);
            return result;
        }
        if (/403|forbidden/i.test(String((lastError as Error | undefined)?.message ?? lastError))) {
            throw new Error(`${id.startsWith('yt:') ? 'YouTube' : 'JioSaavn'} refused the available audio streams (HTTP 403). Try another recording or an offline copy.`);
        }
        if (lastError) throw lastError;
        throw new Error('The provider returned no playable audio for this track.');
    })();
    downloads.set(requestKey, pending);
    try { return await pending; } finally { downloads.delete(requestKey); }
}

export async function importAudio(): Promise<void> {
    // Initialize directories/index before the native picker copies files.
    await storage.snapshot();
    const { songs } = await files.importAudio();
    for (const { song } of songs) {
        song.thumbnails = song.thumbnails.map((thumb) => ({ ...thumb, url: thumb.url ? Capacitor.convertFileSrc(thumb.url) : undefined }));
    }
    await storage.edit((state) => {
        for (const song of songs) rememberSong(state, song);
    });
}

const iosUpdateStatus = () => ({ current: "", phase: "idle" as const });

// The HTTP bridge buffers whole responses, so ask a live stream only for its
// headers. Servers that refuse HEAD are left for the native player to judge.
async function probeStation(url: string): Promise<StationResponse> {
    const options = { url, connectTimeout: 10_000, readTimeout: 10_000 };
    if (isStationPlaylist('', url)) {
        const response = await CapacitorHttp.get({ ...options, responseType: 'text' });
        if (response.status !== 200) throw new Error(`The station returned HTTP ${response.status}.`);
        return { type: 'audio/x-mpegurl', text: String(response.data) };
    }
    const response = await CapacitorHttp.request({ ...options, method: 'HEAD' })
        .catch(() => { throw new Error('Could not reach the station. Check the URL and your connection.'); });
    if (response.status === 404) throw new Error('The station returned HTTP 404.');
    if (response.status !== 200) return { type: '' };
    const header = (name: string) => Object.entries(response.headers).find(([key]) => key.toLowerCase() === name)?.[1];
    return { type: mediaType(header('content-type')), name: header('icy-name') };
}

export const androidClient: Routes = {
    ...androidScrobbling,
    nearbyListen: () => nearby.listen(),
    nearbyReceive: async () => (await nearby.receive()).packets,
    nearbyClose: () => nearby.close(),
    nearbySend: (addresses, port, packet) => nearby.send({ addresses, port, packet }),
    async wayshipConnect(deviceName) {
        const label = (deviceName?.trim() || (isIOS ? 'iPhone' : 'Android')).slice(0, 60);
        const url = new URL('https://wayship.link/connect');
        url.searchParams.set('app', 'zeta');
        url.searchParams.set('name', 'Zeta');
        url.searchParams.set('device_name', label);
        const state = crypto.randomUUID();
        url.searchParams.set('redirect', 'zeta://wayship/callback');
        url.searchParams.set('state', state);
        const { Browser } = await import('@capacitor/browser');
        const { App } = await import('@capacitor/app');
        let listener: PluginListenerHandle | undefined;
        let listenerPromise: Promise<PluginListenerHandle> | undefined;
        try {
            const callback = new Promise<{ token: string; accountId: string; handle: string; connId: number | null; deviceName: string }>((resolve, reject) => {
                const timeout = setTimeout(() => reject(new Error('Wayship sign-in timed out.')), 180_000);
                listenerPromise = App.addListener('appUrlOpen', ({ url: callbackUrl }) => {
                    try {
                        const parsed = new URL(callbackUrl);
                        if (parsed.protocol !== 'zeta:' || parsed.hostname !== 'wayship' || parsed.pathname !== '/callback') return;
                        if (parsed.searchParams.get('state') !== state) return;
                        const token = parsed.searchParams.get('token') || '';
                        if (!token.startsWith('wsa_')) throw new Error('Wayship returned an invalid app token.');
                        clearTimeout(timeout);
                        resolve({
                            token,
                            accountId: parsed.searchParams.get('account_id') || '',
                            handle: parsed.searchParams.get('handle') || '',
                            connId: Number(parsed.searchParams.get('conn_id')) || null,
                            deviceName: label,
                        });
                    } catch (error) { clearTimeout(timeout); reject(error); }
                }).then((handle) => { listener = handle; return handle; });
            });
            await Browser.open({ url: url.toString() });
            return await callback;
        } finally {
            await (listener ?? await listenerPromise?.catch(() => undefined))?.remove().catch(() => {});
            await Browser.close().catch(() => {});
        }
    },
    updateStatus: async () => isIOS ? iosUpdateStatus() : (await import('./updates')).updateRoutes.updateStatus(),
    checkForZetaUpdate: async () => isIOS ? iosUpdateStatus() : (await import('./updates')).updateRoutes.checkForZetaUpdate(),
    applyZetaUpdate: async () => isIOS ? iosUpdateStatus() : (await import('./updates')).updateRoutes.applyZetaUpdate(),
    radioResolve: async (input) => resolveStation(input, probeStation, true),
    radioStream: async (url) => parseStationUrl(url, true).href,
    async radioStop() {},
    async anameCatalog(search) {
        const response = await CapacitorHttp.get({
            url: anameCatalogUrl(search), connectTimeout: 15_000, readTimeout: 15_000,
            responseType: 'json', disableRedirects: true,
        });
        if (response.status !== 200) throw new Error(`Aname returned HTTP ${response.status}`);
        return parseAnamePage(response.data, search.format);
    },
    async openAname(target) {
        const { Browser } = await import('@capacitor/browser');
        await Browser.open({ url: anameLink(target) });
    },
    async openScrobblingLink(url) {
        const target = new URL(url);
        if (target.protocol !== 'https:' || !['www.last.fm', 'last.fm', 'listenbrainz.org'].includes(target.hostname)) throw new Error('Invalid account connection link.');
        const { Browser } = await import('@capacitor/browser');
        await Browser.open({ url });
    },
    async musicLoadLibrary() { return library(); },
    async musicSearch(query, provider) {
        const data = await storage.snapshot();
        return cacheSongs((await providers.search(query, provider)).map((song) => ({ ...song, isDownloaded: !!data.songs[song.id]?.file })));
    },
    musicSearchExtras: providers.searchExtras,
    musicSearchPlaylists: providers.searchPlaylists,
    musicSearchAlbums: providers.searchAlbums,
    musicSearchVideos: providers.searchVideos,
    musicVideoStream: providers.videoStream,
    async openMusicVideo(videoId) {
        if (!/^[\w-]{11}$/.test(videoId)) throw new Error('Invalid YouTube video ID.');
        const { Browser } = await import('@capacitor/browser');
        await Browser.open({ url: `https://www.youtube.com/watch?v=${videoId}` });
    },
    async musicArtist(idOrQuery, nameHint) {
        const data = await storage.snapshot();
        const downloaded = new Set(Object.values(data.songs).filter((s) => s.file).map((s) => s.song.id));
        const res = await providers.artist(idOrQuery, nameHint, downloaded);
        cacheSongs(res.topSongs);
        return res;
    },
    async musicArtistSongs(artistId, nameHint) {
        const data = await storage.snapshot();
        const downloaded = new Set(Object.values(data.songs).filter((s) => s.file).map((s) => s.song.id));
        return cacheSongs(await providers.artistSongs(artistId, nameHint, downloaded));
    },
    async musicCollection(id) {
        const data = await storage.snapshot();
        const downloaded = new Set(Object.values(data.songs).filter((s) => s.file).map((s) => s.song.id));
        const res = await providers.collection(id, downloaded);
        cacheSongs(res.tracks);
        return res;
    },
    musicSearchSuggestions: providers.suggestions,
    async musicTrack(id) {
        if (!isPublicTrackId(id)) throw new Error('Invalid Zeta track link.');
        return (await storage.snapshot()).songs[id]?.song ?? songCache.get(id) ?? providers.track(id);
    },
    musicLyrics: providers.lyrics,
    async musicPreparePlayback(id, quality) {
        if (!/^yt:[\w-]{11}$/.test(id) || !isAudioQuality(quality) || (await storage.song(id))?.file || await cachedAudio(id, quality)) return;
        await providers.prepareAudio(id);
    },
    async musicStream(id, _encrypted, persist = true, track, quality: AudioQuality = 'best', progressive = false): Promise<Stream> {
        const indexed = await storage.song(id);
        const save = !!indexed?.file || (persist && !!indexed);
        let earlyUri: string | undefined;
        let onPlayable: ((uri: string, mimetype: string) => void) | undefined;
        const opening = isAndroid && progressive && !indexed?.file && id.startsWith('yt:') ? new Promise<Stream>((resolve) => {
            onPlayable = (uri, mimetype) => {
                if (earlyUri) return;
                earlyUri = uri;
                resolve({ data: new Uint8Array(), nativeUri: uri, url: uri, mimetype });
            };
        }) : null;

        const completed = download(id, track, save, quality, onPlayable).then(async (stored) => {
            const { uri } = await Filesystem.getUri({ directory: stored.directory, path: stored.file! });
            const stream = { data: new Uint8Array(), url: Capacitor.convertFileSrc(uri), nativeUri: uri, mimetype: stored.mimetype!, savedToDisk: stored.directory === Directory.Data };
            if (earlyUri) {
                const { cache } = await import('../state/player.svelte');
                const record = cache.get(id);
                if (record?.stream.nativeUri === earlyUri) record.stream = stream;
                if (stream.savedToDisk) (await import('../state/library.svelte')).libraryState.markDownloaded(id, stored.song);
            }
            return stream;
        });
        return opening ? Promise.race([opening, completed]) : completed;
    },
    async musicDownloadSong(track, id, quality: AudioQuality = 'best') {
        if (!track && !id) throw new Error('Choose a song to download.');
        return (await download(track?.id ?? id!, track, true, quality)).song;
    },
    async musicPlaylistCreate(name) {
        const trimmed = name.trim();
        if (!trimmed) throw new Error('Enter a playlist name.');
        return storage.edit((state) => {
            const playlist = { id: `${crypto.randomUUID()}.m3u8`, name: trimmed, tracks: [], createdAt: Date.now() };
            state.playlists.push(playlist);
            return playlist;
        });
    },
    async musicPlaylistSave(name, tracks) {
        return storage.edit((state) => {
            const items = [...new Map(tracks.map((track) => [track.id, track])).values()];
            if (!items.length) throw new Error('Choose tracks to save to the playlist.');
            const saved = items.map(({ recommendation: _reason, ...track }) => {
                state.songs[track.id] ??= { song: { ...track, isDownloaded: false } };
                return state.songs[track.id].song;
            });
            const playlist = { id: `${crypto.randomUUID()}.m3u8`, name: name.trim() || 'Untitled playlist', tracks: saved, createdAt: Date.now() };
            state.playlists.push(playlist);
            return playlist;
        });
    },
    async musicPlaylistRename(id, name) {
        if (!name.trim()) throw new Error('Enter a playlist name.');
        return storage.edit((state) => { const p = requirePlaylist(state, id, true); p.name = name.trim(); return p; });
    },
    async musicPlaylistDelete(id) {
        await storage.edit((state) => {
            requirePlaylist(state, id, true);
            state.playlists = state.playlists.filter((p) => p.id !== id);
        });
    },
    async musicPlaylistAddTrack(id, track, trackId) {
        const data = await storage.snapshot();
        const key = track?.id ?? trackId;
        const song = key ? data.songs[key]?.song ?? track ?? songCache.get(key) : undefined;
        if (!song) throw new Error('Choose a song to add.');
        const saved = await storage.edit((state) => {
            const playlist = requirePlaylist(state, id);
            state.songs[song.id] ??= { song };
            const canonical = state.songs[song.id].song;
            if (!playlist.tracks.some((t) => t.id === song.id)) playlist.tracks.push(canonical);
            return canonical;
        });
        return { song: saved };
    },
    async musicPlaylistRemoveTrack(id, trackId) {
        await storage.edit((state) => { const p = requirePlaylist(state, id); p.tracks = p.tracks.filter((t) => t.id !== trackId); });
    },
    async musicPlaylistReorder(id, ids) {
        return storage.edit((state) => {
            const playlist = requirePlaylist(state, id);
            const tracks = new Map(playlist.tracks.map((song) => [song.id, song]));
            if (ids.length !== tracks.size || new Set(ids).size !== tracks.size || ids.some((key) => !tracks.has(key))) {
                throw new Error('The playlist changed. Refresh it before reordering.');
            }
            playlist.tracks = ids.map((key) => tracks.get(key)!);
            return playlist;
        });
    },
    async musicPlaylistUpdateThumbnail(id, thumbnail) {
        return storage.edit((state) => { const p = requirePlaylist(state, id); p.thumbnail = thumbnail; return p; });
    },
    async musicRadio(seed, exclude = [], focused = false) {
        const data = await storage.snapshot();
        const downloaded = new Set(Object.entries(data.songs).filter(([, song]) => song.file).map(([id]) => id));
        const songs = await providers.radio(seed, exclude, downloaded, focused);
        return cacheSongs(songs.map((song) => ({
            ...song,
            isDownloaded: !!data.songs[song.id]?.file,
        })));
    },
    async musicRepairMetadata() { return { repaired: [], remaining: 0 }; },
    async musicCover() { return null; },
    async fetchImage(url) {
        const response = await fetch(url);
        if (!response.ok) return null;
        return { data: new Uint8Array(await response.arrayBuffer()), mimetype: response.headers.get('content-type') || 'image/jpeg' };
    },
    async getSettings() { return { musicDir: 'On this device', isRemote: false, discordRpcEnabled: false, youtubeCookiesConfigured: false, youtubeBrowserProfileId: null }; },
    async setDiscordRpcEnabled() { return false; },
    setMusicDir: unsupported, pickMusicDirectory: unsupported,
    pickYoutubeCookies: unsupported, clearYoutubeCookies: unsupported,
    listYoutubeBrowserProfiles: unsupported, setYoutubeBrowserProfile: unsupported,
    zetaPickBackup: async () => (await import('./backups')).backupRoutes.zetaPickBackup(),
    zetaBackupBytes: async (audio) => (await import('./backups')).backupRoutes.zetaBackupBytes(audio),
    zetaImportBytes: async (bytes) => (await import('./backups')).backupRoutes.zetaImportBytes(bytes),
    async musicStorage() {
        const data = await storage.snapshot();
        const audio = (await Promise.all(Object.values(data.songs).map(async ({ song, file }) => {
            if (!file) return null;
            const info = await Filesystem.stat({ directory: Directory.Data, path: file }).catch(() => null);
            return info ? { id: song.id, title: song.title, bytes: info.size, removable: /^(yt|js):/.test(song.id) } : null;
        }))).filter((entry) => entry !== null);
        const cached = await Filesystem.readdir({ directory: Directory.Cache, path: `${MUSIC_PATH}/audio` }).catch(() => null);
        return { audio, cacheBytes: cached?.files.reduce((sum, file) => sum + (file.size ?? 0), 0) ?? 0 };
    },
    async musicOfflineTracks() {
        const { songs } = await storage.snapshot();
        const files = (await Filesystem.readdir({ directory: Directory.Data, path: `${MUSIC_PATH}/audio` })).files;
        const present = new Set(files.filter(({ type }) => type === 'file').map(({ name }) => `${MUSIC_PATH}/audio/${name}`));
        return Object.values(songs).flatMap(({ song, file }) => file && present.has(file) ? [{ ...song, isDownloaded: true }] : []);
    },
    async musicRemoveDownload(id) {
        if (!/^(yt|js):/.test(id)) throw new Error('Only provider downloads can be removed here.');
        const current = (await storage.snapshot()).songs[id];
        if (!current?.file) return;
        const file = current.file;
        await storage.edit((data) => rememberSong(data, { song: { ...current.song, isDownloaded: false } }));
        try {
            await Filesystem.deleteFile({ directory: Directory.Data, path: file });
        } catch (error) {
            if ((error as { code?: string }).code === 'OS-PLUG-FILE-0008') return;
            await storage.edit((data) => rememberSong(data, current));
            throw error;
        }
    },
    async musicClearCache() {
        const cached = await Filesystem.readdir({ directory: Directory.Cache, path: `${MUSIC_PATH}/audio` }).catch(() => null);
        if (!cached) return;
        const playing = (await import('../state/player.svelte')).playerState.currentTrack?.id;
        const { cache } = await import('../state/player.svelte');
        const protectedFile = playing ? temporary.get(playing)?.file : undefined;
        for (const file of cached.files) {
            if (file.type !== 'file' || file.name.endsWith('.part')) continue;
            const path = `${MUSIC_PATH}/audio/${file.name}`;
            if (path === protectedFile) continue;
            await Filesystem.deleteFile({ directory: Directory.Cache, path });
            for (const [id, item] of temporary) if (item.file === path) { temporary.delete(id); cache.delete(id); }
        }
    },
    zetaExport: async (audio) => (await import('./backups')).backupRoutes.zetaExport(audio),
    zetaImport: async () => (await import('./backups')).backupRoutes.zetaImport(),
    zetaUndoImportTime: async () => (await import('./backups')).backupRoutes.zetaUndoImportTime(),
    zetaUndoImport: async () => (await import('./backups')).backupRoutes.zetaUndoImport(),
    muzzaExport: async () => (await import('./backups')).backupRoutes.muzzaExport(),
    muzzaImport: async () => (await import('./backups')).backupRoutes.muzzaImport(),
    muzzaExportTo: unsupported, muzzaImportFrom: unsupported,
    m3uImport: unsupported, m3uImportFrom: unsupported, spotifyPlaylistImport: unsupported,
    spotifyPlaylistImportFrom: unsupported,
    async spotifyPlaylistImportUrl(url) {
        const data = await storage.snapshot();
        const downloaded = new Set(Object.values(data.songs).filter((entry) => entry.file).map(({ song }) => song.id));
        const { name, songs, skipped } = await providers.spotifyPlaylist(url, downloaded);
        const playlist = await androidClient.musicPlaylistSave(name, songs);
        return { playlist, imported: playlist.tracks.length, skipped };
    },
    async youtubePlaylistImport(url) {
        const { songs } = await storage.snapshot();
        const downloaded = new Set(Object.values(songs).filter(({ file }) => file).map(({ song }) => song.id));
        const { name, songs: tracks, skipped } = await providers.youtubePlaylist(url, downloaded);
        const playlist = await androidClient.musicPlaylistSave(name, tracks);
        return { playlist, imported: tracks.length, skipped };
    },
    async statsRecordEvent(songId, playTimeMs, timestamp = Date.now(), name) {
        if (!songId || !Number.isFinite(playTimeMs) || playTimeMs < 1000) return;
        await storage.edit((state) => {
            state.events.push({ songId, playTimeMs: Math.round(playTimeMs), timestamp });
            if (name) state.names[songId] = name;
        });
    },
    async statsLastPlayed(ids) {
        const wanted = new Set(ids);
        const last = new Map<string, number>();
        for (const { songId, timestamp } of (await storage.snapshot()).events) {
            if (wanted.has(songId)) last.set(songId, Math.max(last.get(songId) ?? 0, timestamp));
        }
        return Object.fromEntries(last);
    },
    async statsSummary(limit = 30, filter) {
        const { summarize } = await import('./stats');
        return summarize(await storage.snapshot(), limit, filter);
    },
    mprisUpdate: noop, clearRPC: noop, async setRPC() { return null; }, async rpcArtwork() { return ''; },
    airplayAvailable: () => false,
    airplayState: () => ({ active: false, status: 'paused' as const, external: false, position: 0, duration: 0, volume: 1, loaded: false }),
    airplayLoad: unsupported, airplayShare: unsupported, airplayShareStream: unsupported, airplayTransport: unsupported, airplayShowPicker: unsupported, airplayStop: unsupported,
    async windowSetMinimizeToTray() { return false; },
    async windowTakeTrackLink() { return null; },
    windowMinimize: noop, async windowMaximizeToggle() { return false; }, async windowIsMaximized() { return false; },
    windowClose: noop, windowResizeStart: noop, windowResizeMove: noop, windowResizeEnd: noop,
};
