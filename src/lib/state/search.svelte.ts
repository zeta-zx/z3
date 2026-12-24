import { browser } from "$app/environment";
import { client } from "$lib/ephaptic";
import type { Artist, CollectionSummary, MusicProvider, Song } from "$lib/schema";
import { libraryState } from "$lib/state/library.svelte";
import { searchSavedSongs } from "$lib/saved-song-search";
import { requestCache } from "$lib/request-cache";

const RECENT_KEY = "zeta:recent-searches";
const songs = requestCache<string, Song[]>(90_000);
const suggestions = requestCache<string, string[]>(90_000);
const queryKey = (q: string) => q.trim().replace(/\s+/g, " ").toLowerCase();
export const searchSongs = (q: string, provider: MusicProvider) =>
    songs(`${provider}:${queryKey(q)}`, () => client.musicSearch(q, provider));
export const searchSuggestions = (q: string) =>
    suggestions(queryKey(q), () => client.musicSearchSuggestions(q));

/** Search state lives outside the page so results survive navigation. */
class SearchStore {
    query = $state("");
    lastQuery = $state("");
    provider = $state<MusicProvider>("yt");
    results = $state<Song[]>([]);
    artists = $state<Artist[]>([]);
    albums = $state<CollectionSummary[]>([]);
    playlists = $state<CollectionSummary[]>([]);
    videos = $state<Song[]>([]);
    videosLoading = $state(false);
    videosError = $state("");
    loading = $state(false);
    error = $state("");
    /** The results are songs saved on this device, because search couldn't reach the network. */
    offline = $state(false);
    recent = $state<string[]>(browser ? JSON.parse(localStorage.getItem(RECENT_KEY) || "[]") : []);

    private seq = 0;

    clear() {
        this.seq++;
        this.query = "";
        this.lastQuery = "";
        this.results = [];
        this.artists = [];
        this.albums = [];
        this.playlists = [];
        this.videos = [];
        this.videosLoading = false;
        this.videosError = "";
        this.loading = false;
        this.error = "";
        this.offline = false;
    }

    async run(query = this.query) {
        const q = query.trim();
        if (!q) return;
        this.query = q;
        this.error = "";
        this.offline = false;
        this.results = [];
        this.artists = [];
        this.albums = [];
        this.playlists = [];
        this.videos = [];
        this.videosError = "";
        this.videosLoading = false;
        this.loading = true;
        this.lastQuery = q;
        const seq = ++this.seq;
        const provider = $state.snapshot(this.provider);
        if (browser && !navigator.onLine) {
            this.loading = false;
            this.showSaved(q);
            return;
        }
        // Extras can arrive later. Never block playing a song on a playlist,
        // artist, or video shelf.
        try {
            const primary = searchSongs(q, provider);
            void this.loadExtras(q, provider, seq);
            const results = await primary;
            if (seq !== this.seq) return;
            this.results = results;
            this.remember(q);
            if (provider === "yt") void this.loadVideos(q, seq);
        } catch (err: any) {
            if (seq !== this.seq) return;
            this.error = err?.message ?? String(err);
            // Lost the connection mid-search, or the network is unreachable:
            // fall back to whatever is saved on this device.
            const saved = searchSavedSongs(q, libraryState.tracks.values());
            if (!navigator.onLine || saved.length) this.showSaved(q, saved);
        } finally {
            if (seq === this.seq) this.loading = false;
        }
    }

    /** Show songs saved on this device that match the query. */
    private showSaved(q: string, saved = searchSavedSongs(q, libraryState.tracks.values())) {
        this.offline = true;
        this.results = saved;
        this.artists = [];
        this.albums = [];
        this.playlists = [];
        this.videos = [];
        this.lastQuery = q;
        this.remember(q);
    }

    private async loadExtras(query: string, provider: MusicProvider, seq: number) {
        try {
            const extras = await client.musicSearchExtras(query, provider);
            if (seq !== this.seq || this.offline) return;
            this.artists = extras.artists;
            this.albums = [...new Map(extras.albums.map((album) => [album.id, album])).values()].slice(0, 12);
            this.playlists = [...new Map(extras.playlists.map((list) => [list.id, list])).values()].slice(0, 12);
        } catch { /* Song search still works when an optional shelf is unavailable. */ }
    }

    private async loadVideos(query: string, seq: number) {
        this.videosLoading = true;
        try {
            const videos = await client.musicSearchVideos(query);
            if (seq !== this.seq) return;
            this.videos = videos;
        } catch (err) {
            if (seq === this.seq) this.videosError = err instanceof Error ? err.message : String(err);
        } finally {
            if (seq === this.seq) this.videosLoading = false;
        }
    }

    remember(q: string) {
        this.recent = [q, ...this.recent.filter((r) => r.toLowerCase() !== q.toLowerCase())].slice(0, 10);
        localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
    }

    forget(q: string) {
        this.recent = this.recent.filter((r) => r !== q);
        localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
    }
}

export const searchState = new SearchStore();
