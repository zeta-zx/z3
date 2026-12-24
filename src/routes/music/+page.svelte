<script module lang="ts">
    import type { Artist, CollectionSummary, Song } from "$lib/schema";
    let chartsCache: { at: number; lists: CollectionSummary[] } | undefined;
    let homeCache: { at: number; key: string; songs: Song[]; similar: Artist[]; discover: Artist[] } | undefined;
</script>

<script lang="ts">
    import { goto } from "$app/navigation";
    import Icon from "$lib/components/Icon.svelte";
    import Cover from "$lib/components/Cover.svelte";
    import MediaCard from "$lib/components/MediaCard.svelte";
    import { isLiveRadio } from "$lib/live-radio";
    import ArtistLinks from "$lib/components/ArtistLinks.svelte";
    import { client } from "$lib/ephaptic";
    import { anniversaryWindow } from "$lib/listening-history";
    import { onMount, untrack } from "svelte";
    import { browser } from "$app/environment";
    import { libraryState, FAVOURITES_ID } from "$lib/state/library.svelte";
    import { playerState, playPlaylist, playTrack, togglePlay } from "$lib/state/player.svelte";
    import { statsState } from "$lib/state/stats.svelte";
    import { lyricsState } from "$lib/state/lyrics.svelte";
    import { ui } from "$lib/state/ui.svelte";
    import { collectionMenu, openPlaylist, openCollection, playCollection, radioFrom, trackMenu } from "$lib/actions";
    import { filterPlaylistRecommendations, filterRecommendationsByArtist, offlineRadioTracks, rankRecommendationLists } from "$lib/playlist-recommendations";
    import { splitArtistCredits } from "$lib/music-metadata";
    import { formatLongDuration, slimSong } from "$lib/utils";
    import { tilt } from "$lib/tilt";
    import type { Playlist } from "$lib/schema";

    $effect(() => {
        statsState.load();
    });

    onMount(() => {
        const timer = setTimeout(() => void loadWorldwidePlaylists(), 550);
        return () => { clearTimeout(timer); recommendationRequest++; };
    });

    const hour = new Date().getHours();
    const greeting = hour < 5 ? "Still up?" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
    const greetingIcon = hour < 5 || hour >= 20 ? "moon-star" : hour < 12 ? "sunrise" : hour < 18 ? "sun" : "sunset";

    type StatSong = { id: string; title: string; artists: string[]; thumbnailUrl?: string };

    /** Prefer the rich library copy of a song; otherwise rebuild one from stats. */
    function toSong(s: StatSong): Song {
        const found = libraryState.tracks.get(s.id);
        if (found) return found;
        return {
            id: s.id,
            title: s.title,
            artists: s.artists.map((name) => ({ name, thumbnails: [] })),
            thumbnails: s.thumbnailUrl ? [{ url: s.thumbnailUrl }] : [],
            album: null,
            duration: 0,
            isDownloaded: false,
        };
    }

    let anniversary = $state<StatSong[]>([]);
    let anniversaryDate = $state<Date>();
    const anniversaryTracks = $derived(anniversary.map(toSong));

    onMount(() => {
        let active = true;
        let loadedDay = -1;
        const loadAnniversary = async () => {
            const { date, from, until } = anniversaryWindow();
            if (from === loadedDay) return;
            loadedDay = from;
            anniversary = [];
            try {
                const { topSongs } = await client.statsSummary(10, { from, until });
                if (active && loadedDay === from) {
                    anniversary = topSongs;
                    anniversaryDate = date;
                }
            } catch {
                if (loadedDay === from) loadedDay = -1;
            }
        };
        void loadAnniversary();
        const timer = setInterval(() => void loadAnniversary(), 60_000);
        return () => { active = false; clearInterval(timer); };
    });

    const recent = $derived.by(() => {
        const seen = new Set<string>();
        return (statsState.summary?.history ?? []).filter((h) => !seen.has(h.id) && seen.add(h.id)).slice(0, 14).map(toSong);
    });
    const top = $derived((statsState.summary?.topSongs ?? []).slice(0, 14).map(toSong));
    const radios = $derived(top.slice(0, 8));

    const favourites = $derived(libraryState.getPlaylist(FAVOURITES_ID)?.tracks ?? []);
    let lastFavouritePlays = $state<Record<string, number> | null>(null);
    $effect(() => {
        const ids = favourites.map(({ id }) => id);
        let stale = false;
        lastFavouritePlays = null;
        void client.statsLastPlayed(ids).then((plays) => {
            if (!stale) lastFavouritePlays = plays;
        }).catch(() => {});
        return () => { stale = true; };
    });
    const forgotten = $derived.by(() => {
        if (!lastFavouritePlays) return [];
        const cutoff = Date.now() - 90 * 24 * 60 * 60 * 1000;
        return favourites.filter(({ id }) => lastFavouritePlays![id] > 0 && lastFavouritePlays![id] < cutoff)
            .toSorted((a, b) => lastFavouritePlays![a.id] - lastFavouritePlays![b.id]).slice(0, 12);
    });

    type MixSource = "recent" | "favourites" | "downloads";
    function initialMixSource(): MixSource {
        const saved = browser && localStorage.getItem("zeta:home-mix");
        if (saved === "downloads" || (browser && !navigator.onLine)) return "downloads";
        return saved === "favourites" ? "favourites" : "recent";
    }
    let mixSource = $state<MixSource>(initialMixSource());
    const hasDownloads = $derived([...libraryState.tracks.values()].some((song) => song.isDownloaded));
    const hasFavourites = $derived(!!libraryState.favourites?.tracks.length);

    function changeMix(source: MixSource) {
        if (source === mixSource) return;
        mixSource = source;
        localStorage.setItem("zeta:home-mix", source);
        recommendations = [];
        similarArtists = [];
        discoveryArtists = [];
        void loadRecommendations();
    }

    function playMix() {
        if (!recommendations.length) return;
        playPlaylist({ id: "home:mix", name: "Recommended for you", createdAt: Date.now(), isProtected: true, tracks: [...recommendations] }, 0, false);
    }

    let recommendations = $state<Song[]>([]);
    let similarArtists = $state<Artist[]>([]);
    let discoveryArtists = $state<Artist[]>([]);
    let artistTab = $state<"similar" | "discover">("similar");
    let worldwidePlaylists = $state<CollectionSummary[]>([]);
    let chartsLoading = $state(true);
    let chartsStarted = false;
    let recommendationSource = $state("");
    let recommendationsLoading = $state(false);
    let recommendationsUnavailable = $state(false);
    let recommendationRequest = 0;
    let recommendationStarted = false;

    async function loadWorldwidePlaylists() {
        if (chartsStarted) return;
        chartsStarted = true;
        if (chartsCache && Date.now() - chartsCache.at < 15 * 60_000) {
            worldwidePlaylists = chartsCache.lists;
        } else {
            let lists = await client.musicSearchPlaylists("Top 100 Global", "yt").catch(() => []);
            if (!lists.length) lists = await client.musicSearchPlaylists("Viral 50 Global", "yt").catch(() => []);
            worldwidePlaylists = [...new Map(lists.map((list) => [list.id, list])).values()].slice(0, 12);
            if (worldwidePlaylists.length) chartsCache = { at: Date.now(), lists: [...worldwidePlaylists] };
        }
        chartsLoading = false;
    }

    function selectTasteSeeds(songs: Song[], limit = 4) {
        const seenSongs = new Set<string>();
        const candidates = songs.filter((song) => {
            const songKey = `${song.title.toLowerCase()}|${song.artists[0]?.name.toLowerCase() ?? ""}`;
            if (seenSongs.has(songKey)) return false;
            seenSongs.add(songKey);
            return true;
        });
        const seeds: Song[] = [];
        const seenArtists = new Set<string>();
        for (let i = 0; i < limit && seeds.length < candidates.length; i++) {
            const position = Math.round(i * (candidates.length - 1) / Math.max(limit - 1, 1));
            const song = candidates.slice(position).find((candidate) => {
                const artist = candidate.artists[0]?.name.toLowerCase() ?? "";
                return !seeds.includes(candidate) && (!artist || !seenArtists.has(artist));
            }) ?? candidates.find((candidate) => {
                const artist = candidate.artists[0]?.name.toLowerCase() ?? "";
                return !seeds.includes(candidate) && (!artist || !seenArtists.has(artist));
            });
            if (!song) break;
            seeds.push(song);
            const artist = song.artists[0]?.name.toLowerCase();
            if (artist) seenArtists.add(artist);
        }
        return seeds;
    }

    async function loadRecommendations(refresh = false) {
        const request = ++recommendationRequest;
        recommendationsUnavailable = false;

        const history = (statsState.summary?.history ?? []).map(toSong);
        const frequent = (statsState.summary?.topSongs ?? []).map(toSong);
        const saved = [...libraryState.tracks.values()];
        const favourites = libraryState.favourites?.tracks ?? [];
        const fromFavourites = mixSource === "favourites" && favourites.length > 0;
        const recent = [...history.slice(0, 12), ...frequent.slice(0, 4)];
        const taste = fromFavourites ? favourites : recent.length ? recent : saved;
        const heard = [...history, ...frequent, ...saved, ...(playerState.currentTrack ? [playerState.currentTrack] : [])];
        const seeds = selectTasteSeeds(taste, 3);
        if (mixSource === "downloads") {
            recommendationSource = "your downloads";
            recommendationsLoading = true;
            try {
                const files = await client.musicOfflineTracks();
                if (request !== recommendationRequest) return;
                const lists = (seeds.length ? seeds : [undefined]).map((seed) => offlineRadioTracks(seed, files, libraryState.playlists));
                const ranked = rankRecommendationLists(lists);
                const recentIds = new Set(history.slice(0, 12).map((song) => song.id));
                recommendations = [...ranked.filter((song) => !recentIds.has(song.id)), ...ranked.filter((song) => recentIds.has(song.id))].slice(0, 20);
            } catch {
                if (request === recommendationRequest) recommendationsUnavailable = true;
            } finally {
                if (request === recommendationRequest) recommendationsLoading = false;
            }
            return;
        }
        if (!seeds.length) { recommendationsLoading = false; return; }
        recommendationSource = seeds.map((song) => song.artists[0]?.name || song.title).join(", ");

        const key = [mixSource, ...seeds.map(({ id }) => id)].join('|');
        if (!refresh && homeCache?.key === key && Date.now() - homeCache.at < 15 * 60_000) {
            recommendationsLoading = false;
            recommendations = homeCache.songs;
            similarArtists = homeCache.similar;
            discoveryArtists = homeCache.discover;
            if (!similarArtists.length && discoveryArtists.length) artistTab = "discover";
            return;
        }

        recommendationsLoading = true;
        const artistKey = (name: string) => name.trim().toLowerCase();
        const listened = new Set(heard.flatMap((song) => song.artists.map((artist) => artistKey(artist.name))));
        const omit = [...new Set(heard.map(({ id }) => id))].slice(0, 200);
        const radioLists: Song[][] = seeds.map(() => []);
        let related: Artist[] = [];
        let discovered: Artist[] = [];

        function distinct(artists: Artist[], excluded: Set<string>) {
            const unique = new Set(excluded);
            return artists.filter(({ name }) => {
                const key = artistKey(name);
                if (!key || unique.has(key)) return false;
                unique.add(key);
                return true;
            }).slice(0, 8);
        }

        function publish() {
            if (request !== recommendationRequest) return;
            const radio = rankRecommendationLists(radioLists);
            const songs = filterRecommendationsByArtist(filterPlaylistRecommendations(radio, heard, 100), 20);
            if (songs.length) recommendations = songs;
            similarArtists = related;
            const excluded = new Set([...listened, ...related.map(({ name }) => artistKey(name))]);
            const credits = radio.flatMap((song) => splitArtistCredits(song.artists).map(({ name }) =>
                song.artists.find((artist) => artistKey(artist.name) === artistKey(name)) ?? { name, thumbnails: [] }));
            discovered = distinct(credits, excluded);
            discoveryArtists = discovered;
            if (!related.length && discovered.length) artistTab = "discover";
            else if (!discovered.length && related.length) artistTab = "similar";
        }

        // Radio cards render as soon as any seed returns. Artist chips already
        // include names and thumbnails, so don't fetch a profile for each one.
        const radios = seeds.map(async (seed, index) => {
            const tracks = await client.musicRadio(slimSong($state.snapshot(seed) as Song), omit);
            radioLists[index] = tracks.slice(0, 20);
            publish();
        });
        const name = seeds[0].artists[0]?.name;
        const artists = name ? client.musicArtist(name).then((details) => {
            related = distinct(details.similarArtists, listened);
            publish();
        }) : Promise.resolve();
        const settled = await Promise.allSettled([...radios, artists]);
        if (request !== recommendationRequest) return;
        recommendationsLoading = false;
        recommendationsUnavailable = settled.some((result) => result.status === "rejected");
        const songs = filterRecommendationsByArtist(filterPlaylistRecommendations(rankRecommendationLists(radioLists), heard, 100), 20);
        if (songs.length || related.length || discovered.length) homeCache = { at: Date.now(), key, songs, similar: related, discover: discovered };
    }

    $effect(() => {
        if (!statsState.loading && !libraryState.loading && !recommendationStarted) {
            recommendationStarted = true;
            untrack(() => void loadRecommendations());
        }
    });

    // The hero: what's playing, else the last thing you played.
    const hero = $derived((isLiveRadio(playerState.currentTrack?.id) ? null : playerState.currentTrack) ?? recent[0] ?? null);
    const heroLive = $derived(!!playerState.currentTrack && hero?.id === playerState.currentTrack.id);
    const heroLyric = $derived(heroLive && lyricsState.active >= 0 ? lyricsState.lines[lyricsState.active]?.text : null);

    const isPlaying = (p: Playlist) => playerState.currentPlaylist?.id === p.id;
    const duration = (p: Playlist) => p.tracks.reduce((s, t) => s + (t.duration || 0), 0);

    function heroPlay() {
        if (!hero) return;
        if (heroLive) togglePlay();
        else playTrack(hero);
    }
</script>

<div class="page">
    <section class="hero island" class:has-track={!!hero}>
        <div class="hero-details">
            <div class="hero-text">
                <span class="kicker"><Icon name={greetingIcon} /> {greeting}</span>
                {#if hero}
                    <h1 class="page-title">{heroLive ? "Now playing" : "Pick up where you left off"}</h1>
                    <div class="now">
                        <span class="now-title ellipsis" title={hero.title}>{hero.title}</span>
                        <span class="now-artist ellipsis">
                            <ArtistLinks artists={hero.artists} album={hero.album} showAlbum providerHint={hero.id.startsWith("js:") ? "js" : "yt"} />
                        </span>
                    </div>
                    {#if heroLyric}
                        {#key heroLyric}<p class="lyric"><Icon name="mic-vocal" /><span>{heroLyric}</span></p>{/key}
                    {/if}
                {:else}
                    <h1 class="page-title">What are we listening to?</h1>
                    <p class="muted intro">Search YouTube Music or JioSaavn. Save a song to a playlist and it's yours: stored in your own folder, playable anywhere.</p>
                {/if}
            </div>
            <div class="hero-actions">
                {#if hero}
                    <button class="play-btn" aria-label={heroLive && !playerState.paused ? "Pause" : "Play"} onclick={heroPlay}>
                        <Icon name={heroLive && !playerState.paused ? "pause" : "play"} />
                    </button>
                    {#if heroLive}
                        <button class="btn" onclick={() => ui.openNowPlaying("lyrics")}><Icon name="mic-vocal" /> Lyrics</button>
                        <button class="btn" onclick={() => ui.openNowPlaying("visualizer")}><Icon name="audio-waveform" /> Visualize</button>
                    {/if}
                    <button class="btn" onclick={() => radioFrom(hero)}><Icon name="radio" /> Radio</button>
                {:else}
                    <a class="btn btn-primary" href="/music/search"><Icon name="search" /> Start searching</a>
                {/if}
            </div>
        </div>
        {#if hero}
            <button type="button" class="hero-art" aria-label={heroLive ? "Open now playing" : `Play ${hero.title}`} use:tilt={{ max: 12 }} onclick={() => (heroLive ? ui.openNowPlaying() : playTrack(hero))}>
                {#key hero.id}
                    <Cover thumbnails={hero.thumbnails} title={hero.title} size="100%" radius="var(--hero-art-radius, 26px)" />
                {/key}
                <div class="hero-shine"></div>
            </button>
        {/if}
    </section>

    {#if anniversaryTracks.length && anniversaryDate}
        <section class="section">
            <div class="section-head">
                <div>
                    <h2 class="section-title">On this day last year</h2>
                    <span class="section-sub">{anniversaryDate.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}</span>
                </div>
                <button class="btn" onclick={() => playPlaylist({
                    id: `anniversary:${anniversaryDate?.getTime()}`, name: 'On this day last year',
                    tracks: anniversaryTracks, createdAt: anniversaryDate!.getTime(), isProtected: true,
                }, 0)}><Icon name="play" /> Replay</button>
            </div>
            <div class="shelf">
                {#each anniversaryTracks as song, i (song.id)}
                    <MediaCard
                        title={song.title} artists={song.artists} thumbnails={song.thumbnails} index={i}
                        playing={playerState.currentTrack?.id === song.id} paused={playerState.paused}
                        onclick={() => playTrack(song)}
                        onplay={() => (playerState.currentTrack?.id === song.id ? togglePlay() : playTrack(song))}
                        oncontextmenu={(e) => ui.openMenu(e, trackMenu(song))}
                    />
                {/each}
            </div>
        </section>
    {/if}

    {#if recommendationSource}
        <section class="section discovery">
            <div class="section-head discovery-head">
                <div class="discovery-copy">
                    <h2 class="section-title">Recommended for you</h2>
                    <span class="section-sub">Inspired by {recommendationSource}</span>
                </div>
                <div class="mix-actions">
                    {#if hasFavourites || hasDownloads || mixSource !== "recent"}
                        <button class="btn mix-source" aria-label="Choose recommendation source" onclick={(event) => ui.openMenuAt(event.currentTarget, [
                            { label: "Recent listening", checked: mixSource === "recent", action: () => changeMix("recent") },
                            { label: "Favourites", disabled: !hasFavourites, checked: mixSource === "favourites", action: () => changeMix("favourites") },
                            { label: "Downloads", disabled: !hasDownloads, checked: mixSource === "downloads", action: () => changeMix("downloads") },
                        ])}>{mixSource === "downloads" ? "Downloads" : mixSource === "favourites" ? "Favourites" : "Recent listening"} <Icon name="chevron-down" /></button>
                    {/if}
                    {#if recommendations.length}
                        <button class="btn" onclick={playMix}><Icon name="play" /> Play mix</button>
                    {/if}
                    <button class="icon-btn discovery-refresh" aria-label="Refresh recommendations" title="Refresh recommendations"
                        disabled={recommendationsLoading} onclick={() => loadRecommendations(true)}>
                        <Icon name="refresh-cw" />
                    </button>
                </div>
            </div>
            {#if recommendationsLoading && !recommendations.length}
                <div class="shelf">
                    {#each Array(6) as _, i}
                        <div class="recommendation-skeleton" style:animation-delay="{i * 70}ms"></div>
                    {/each}
                </div>
            {:else if recommendations.length}
                <div class="shelf">
                    {#each recommendations as song, i (song.id)}
                        <MediaCard
                            title={song.title}
                            artists={song.artists}
                            providerHint={song.id.startsWith("js:") ? "js" : "yt"}
                            thumbnails={song.thumbnails}
                            index={i}
                            playing={playerState.currentTrack?.id === song.id}
                            paused={playerState.paused}
                            onclick={() => (playerState.currentTrack?.id === song.id ? togglePlay() : playTrack(song))}
                            onplay={() => (playerState.currentTrack?.id === song.id ? togglePlay() : playTrack(song))}
                            oncontextmenu={(e) => ui.openMenu(e, trackMenu(song))}
                        />
                    {/each}
                    {#if recommendationsLoading}
                        {#each Array(3) as _, i}
                            <div class="recommendation-skeleton" style:animation-delay="{i * 70}ms"></div>
                        {/each}
                    {/if}
                </div>
            {:else}
                <p class="discovery-empty">{recommendationsUnavailable
                    ? "Recommendations are temporarily unavailable."
                    : "Keep listening and we’ll find your next favorite."}</p>
            {/if}
        </section>
    {/if}

    {#if similarArtists.length || discoveryArtists.length}
        <section class="section">
            <div class="section-head">
                <h2 class="section-title">Artists for you</h2>
                <div class="segmented" aria-label="Artist recommendations">
                    <button
                        aria-pressed={artistTab === "similar"}
                        disabled={!similarArtists.length}
                        onclick={() => (artistTab = "similar")}
                    >Similar</button>
                    <button
                        aria-pressed={artistTab === "discover"}
                        disabled={!discoveryArtists.length}
                        onclick={() => (artistTab = "discover")}
                    >Discover</button>
                </div>
            </div>
            {#if artistTab === "similar"}
                <div class="shelf radios">
                    {#each similarArtists as artist, i (artist.id ?? artist.name)}
                        <MediaCard
                            round
                            title={artist.name}
                            subtitle="Similar to your listening"
                            thumbnails={artist.thumbnails}
                            index={i}
                            onclick={() => goto(`/music/artist/name:${encodeURIComponent(artist.name)}`)}
                        />
                    {/each}
                </div>
            {:else}
                <div class="shelf radios">
                    {#each discoveryArtists as artist, i (artist.id ?? artist.name)}
                        <MediaCard
                            round
                            title={artist.name}
                            subtitle="A new artist for you"
                            thumbnails={artist.thumbnails}
                            index={i}
                            onclick={() => goto(`/music/artist/name:${encodeURIComponent(artist.name)}`)}
                        />
                    {/each}
                </div>
            {/if}
        </section>
    {/if}

    {#if libraryState.playlists.length}
        <section class="section">
            <div class="section-head">
                <h2 class="section-title">Your playlists</h2>
                <a class="section-sub link" href="/music/library">See all</a>
            </div>
            <div class="shelf">
                {#each libraryState.playlists as p, i (p.id)}
                    <MediaCard
                        title={p.name}
                        subtitle="{p.tracks.length} songs{p.tracks.length ? ` · ${formatLongDuration(duration(p))}` : ''}"
                        src={p.thumbnail}
                        index={i}
                        playing={isPlaying(p)}
                        paused={playerState.paused}
                        onclick={() => openPlaylist(p)}
                        onplay={p.tracks.length ? () => (isPlaying(p) ? togglePlay() : playPlaylist(p)) : undefined}
                    >
                        {#snippet art()}
                            {#if p.id === FAVOURITES_ID}
                                <div class="fav-art"><Icon name="heart" /></div>
                            {:else}
                                <Cover src={p.thumbnail} title={p.name} size="100%" radius="0" />
                            {/if}
                        {/snippet}
                    </MediaCard>
                {/each}
            </div>
        </section>
    {/if}

    <section class="section">
        <div class="section-head">
            <div>
                <h2 class="section-title">Worldwide charts</h2>
                <span class="section-sub">Global top 100, viral hits, and more</span>
            </div>
            <a class="section-sub link" href="/music/genres">Browse genres</a>
        </div>
        {#if chartsLoading && !worldwidePlaylists.length}
            <div class="shelf">
                {#each Array(5) as _, i}
                    <div class="recommendation-skeleton" style:animation-delay="{i * 70}ms"></div>
                {/each}
            </div>
        {:else if worldwidePlaylists.length}
            <div class="shelf">
                {#each worldwidePlaylists as playlist, i (playlist.id)}
                    <MediaCard
                        title={playlist.title}
                        subtitle={playlist.subtitle ?? "YouTube Music playlist"}
                        thumbnails={playlist.thumbnails}
                        providerHint="yt"
                        index={i}
                        playing={playerState.currentPlaylist?.id === `collection:${playlist.id}`}
                        paused={playerState.paused}
                        onclick={() => openCollection(playlist)}
                        onplay={() => playCollection(playlist)}
                        oncontextmenu={(e) => ui.openMenu(e, collectionMenu(playlist))}
                    />
                {/each}
            </div>
        {:else}
            <p class="discovery-empty">Worldwide playlists aren’t available right now.</p>
        {/if}
    </section>

    {#if radios.length}
        <section class="section">
            <div class="section-head">
                <h2 class="section-title">Stations for you</h2>
                <span class="section-sub">Endless mixes spun from your favourites</span>
            </div>
            <div class="shelf radios">
                {#each radios as song, i (song.id)}
                    <MediaCard
                        round
                        title={song.title}
                        artists={song.artists}
                        providerHint={song.id.startsWith("js:") ? "js" : "yt"}
                        index={i}
                        onclick={() => radioFrom(song)}
                        onplay={() => radioFrom(song)}
                    >
                        {#snippet art()}
                            <div class="vinyl">
                                <div class="grooves"></div>
                                <div class="label-art"><Cover thumbnails={song.thumbnails} title={song.title} size="100%" radius="50%" /></div>
                            </div>
                        {/snippet}
                    </MediaCard>
                {/each}
            </div>
        </section>
    {/if}

    {#if forgotten.length}
        <section>
            <h2 class="section-title">Forgotten favourites</h2>
            <p class="muted">Favourites you haven't played in at least 90 days.</p>
            <div class="forgotten-tracks">
                {#each forgotten as song (song.id)}
                    <button class="btn" onclick={() => playTrack(song)}>{song.title}</button>
                {/each}
            </div>
        </section>
    {/if}

    {#if top.length}
        <section class="section">
            <div class="section-head">
                <h2 class="section-title">On repeat</h2>
                <a class="section-sub link" href="/music/stats">Your stats</a>
            </div>
            <div class="shelf">
                {#each top as song, i (song.id)}
                    <MediaCard
                        title={song.title}
                        artists={song.artists}
                        providerHint={song.id.startsWith("js:") ? "js" : "yt"}
                        thumbnails={song.thumbnails}
                        index={i}
                        playing={playerState.currentTrack?.id === song.id}
                        paused={playerState.paused}
                        onclick={() => playTrack(song)}
                        onplay={() => (playerState.currentTrack?.id === song.id ? togglePlay() : playTrack(song))}
                        oncontextmenu={(e) => ui.openMenu(e, trackMenu(song))}
                    />
                {/each}
            </div>
        </section>
    {/if}

</div>

<style>
    .forgotten-tracks { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
    .hero {
        position: relative;
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        align-items: center;
        gap: 40px;
        padding: 40px 44px;
        margin-top: 12px;
        overflow: hidden;
        animation: rise 0.7s var(--ease-out) both;
    }
    .hero.has-track {
        grid-template-columns: minmax(0, 1fr) minmax(200px, 300px);
    }
    @keyframes rise {
        from {
            opacity: 0;
            transform: translateY(18px);
        }
    }
    /* soft accent bloom inside the island */
    .hero::before {
        content: "";
        position: absolute;
        inset: -40% 30% auto -20%;
        height: 140%;
        background: radial-gradient(closest-side, color-mix(in srgb, var(--accent) 22%, transparent), transparent);
        pointer-events: none;
    }
    :global(.world.desktop) .page {
        container: music-home / inline-size;
    }
    .hero-details,
    .hero-text {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 14px;
        min-width: 0;
    }
    .hero-text {
        align-self: stretch;
    }
    .now {
        display: flex;
        flex-direction: column;
        min-width: 0;
        max-width: 100%;
        margin-top: 4px;
    }
    .now-title {
        font-family: var(--font-display);
        font-size: clamp(22px, 2.4vw, 30px);
        font-weight: 800;
        letter-spacing: -0.03em;
        max-width: 100%;
    }
    .now-artist {
        font-size: 16px;
        color: var(--text-2);
        max-width: 100%;
    }
    .lyric {
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 18px;
        font-weight: 700;
        letter-spacing: -0.01em;
        color: color-mix(in srgb, var(--accent) 55%, white);
        animation: lyric-in 0.5s var(--ease-out);
        max-width: 60ch;
    }
    .lyric :global(svg) {
        width: 17px;
        height: 17px;
        flex-shrink: 0;
        opacity: 0.7;
    }
    @keyframes lyric-in {
        from {
            opacity: 0;
            transform: translateY(8px);
            filter: blur(4px);
        }
    }
    .intro {
        max-width: 56ch;
        font-size: 15.5px;
        line-height: 1.6;
    }
    .hero-actions {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 10px;
        margin-top: 8px;
    }
    .hero-actions .btn {
        height: 42px;
        background: rgb(255 255 255 / 0.1);
    }
    .hero-art {
        --rx: 0deg;
        --ry: 0deg;
        --mx: 50%;
        --my: 0%;
        position: relative;
        aspect-ratio: 1;
        width: 100%;
        border-radius: var(--hero-art-radius, 26px);
        cursor: pointer;
        transform: perspective(900px) rotateX(var(--rx)) rotateY(var(--ry));
        transition: transform 0.2s linear;
        box-shadow: 0 40px 70px -30px rgb(0 0 0 / 0.9), 0 0 60px -20px var(--accent-glow);
        animation: rise 0.8s 0.1s var(--ease-out) both;
    }
    .hero-shine {
        position: absolute;
        inset: 0;
        border-radius: inherit;
        background: radial-gradient(50% 50% at var(--mx) var(--my), rgb(255 255 255 / 0.25), transparent 70%);
        mix-blend-mode: overlay;
        pointer-events: none;
    }

    .mix-actions { display:flex; align-items:center; flex-wrap:wrap; gap:5px; }
    .mix-actions .btn { min-height:29px; padding:4px 10px; font-size:12px; }
    .mix-actions :global(svg) { width:14px; height:14px; }
    .discovery-head {
        flex-wrap:wrap;        align-items: center;
    }
    .discovery-copy {
        display: flex;
        align-items: baseline;
        gap: 12px;
        min-width: 0;
        flex-wrap: wrap;
    }
    .discovery-refresh {
        flex-shrink: 0;
        color: var(--text-2);
    }
    .discovery-refresh:disabled {
        opacity: 0.45;
        cursor: wait;
    }
    .recommendation-skeleton {
        aspect-ratio: 1;
        border-radius: 26px;
        background: linear-gradient(110deg, rgb(255 255 255 / 0.04) 25%, rgb(255 255 255 / 0.1) 45%, rgb(255 255 255 / 0.04) 65%);
        background-size: 220% 100%;
        animation: recommendation-shimmer 1.4s ease-in-out infinite, rise 0.5s var(--ease-out) both;
    }
    @keyframes recommendation-shimmer {
        to { background-position: -220% 0; }
    }
    .discovery-empty {
        padding: 10px 0 2px;
        color: var(--text-2);
        font-size: 14px;
    }

    .fav-art {
        width: 100%;
        height: 100%;
        display: grid;
        place-items: center;
        background: radial-gradient(120% 100% at 0% 0%, #7c5cff, #4a2bd6 45%, #b04ac9);
    }
    .fav-art :global(svg) {
        width: 64px;
        height: 64px;
        fill: #fff;
        margin-bottom: 40px;
        filter: drop-shadow(0 10px 20px rgb(0 0 0 / 0.3));
    }

    /* stations look like records: grooves with the cover as the label */
    .radios {
        grid-auto-columns: 172px;
    }
    .vinyl {
        position: relative;
        width: 100%;
        height: 100%;
        border-radius: 50%;
        background: radial-gradient(circle, #1a1720 0 30%, #0c0a10 31% 100%);
    }
    .grooves {
        position: absolute;
        inset: 0;
        border-radius: 50%;
        background:
            repeating-radial-gradient(circle, rgb(255 255 255 / 0.05) 0 1px, transparent 1px 4px),
            conic-gradient(from 30deg, transparent 0 20%, rgb(255 255 255 / 0.12) 25%, transparent 30% 70%, rgb(255 255 255 / 0.08) 75%, transparent 80%);
    }
    .label-art {
        position: absolute;
        inset: 26%;
        border-radius: 50%;
        overflow: hidden;
        box-shadow: 0 0 0 3px rgb(0 0 0 / 0.5);
        transition: transform 1.2s var(--ease-out);
    }
    .vinyl:hover .label-art {
        transform: rotate(160deg);
    }
    .link:hover {
        color: var(--text);
        text-decoration: underline;
    }

    @media (max-width: 560px) {
        .discovery-copy {
            align-items: flex-start;
            flex-direction: column;
            gap: 2px;
        }
    }
    @media (max-width: 820px) {
        .hero.has-track {
            grid-template-columns: 1fr;
        }
        .hero-art {
            max-width: 240px;
        }
    }
    @container music-home (max-width: 860px) {
        .hero {
            gap: clamp(16px, 3cqi, 26px);
            padding: clamp(18px, 3.5cqi, 30px);
        }
        .hero.has-track {
            --hero-art-radius: clamp(14px, 2.5cqi, 20px);
            grid-template-columns: minmax(0, 1fr) clamp(112px, 23cqi, 175px);
        }
        .hero-text,
        .hero-details {
            gap: 9px;
        }
        .hero.has-track .hero-text .page-title {
            color: var(--text-2);
            font-size: clamp(16px, 2.4cqi, 20px);
            letter-spacing: -0.02em;
            line-height: 1.15;
        }
        .now {
            gap: 4px;
            margin-top: 0;
        }
        .now-title {
            display: -webkit-box;
            -webkit-box-orient: vertical;
            -webkit-line-clamp: 2;
            line-clamp: 2;
            white-space: normal;
            overflow-wrap: anywhere;
            font-size: clamp(26px, 4.8cqi, 38px);
            line-height: 1.08;
        }
        .now-artist {
            font-size: clamp(14px, 2.1cqi, 16px);
        }
        .lyric {
            max-width: 100%;
            font-size: 15px;
        }
        .lyric span {
            overflow: hidden;
            white-space: nowrap;
            text-overflow: ellipsis;
        }
        .hero-actions {
            gap: 8px;
            margin-top: 2px;
        }
        .hero-actions .btn {
            padding-inline: 12px;
        }
        .hero-actions .play-btn {
            width: 44px;
            height: 44px;
        }
    }
    @container music-home (max-width: 620px) {
        .has-track .hero-details {
            display: contents;
        }
        .has-track .hero-art {
            grid-area: 1 / 2;
        }
        .has-track .hero-actions {
            position: relative;
            grid-column: 1 / -1;
            margin-top: 0;
        }
    }
    @media (max-width: 600px) {
        :global(:is([data-os="android"], [data-os="ios"])) .hero {
            gap: 20px;
            padding: 26px 22px 24px;
            margin-top: 4px;
            border-radius: 26px;
        }
        :global(:is([data-os="android"], [data-os="ios"])) .hero-details,
        :global(:is([data-os="android"], [data-os="ios"])) .hero-text {
            gap: 12px;
        }
        :global(:is([data-os="android"], [data-os="ios"])) .hero .page-title {
            max-width: 12ch;
            font-size: clamp(34px, 9.5vw, 40px);
            line-height: 1;
        }
        :global(:is([data-os="android"], [data-os="ios"])) .hero .intro {
            max-width: 36ch;
            font-size: 14px;
            line-height: 1.55;
        }
        :global(:is([data-os="android"], [data-os="ios"])) .hero-actions {
            width: 100%;
            gap: 8px;
            margin-top: 4px;
        }
        :global(:is([data-os="android"], [data-os="ios"])) .hero-actions .btn {
            justify-content: center;
            min-height: 46px;
            padding-inline: 16px;
            border-radius: 15px;
        }
        :global(:is([data-os="android"], [data-os="ios"])) .section {
            margin-top: 30px;
        }
        :global(:is([data-os="android"], [data-os="ios"])) .section-head {
            align-items: flex-end;
            gap: 10px;
            margin-bottom: 8px;
        }
        :global(:is([data-os="android"], [data-os="ios"])) .section-title {
            font-size: 20px;
        }
        :global(:is([data-os="android"], [data-os="ios"])) .section-sub {
            font-size: 11.5px;
        }
        :global(:is([data-os="android"], [data-os="ios"])) .shelf {
            grid-auto-columns: 150px;
            gap: 14px;
            padding: 12px 18px 20px;
            margin: -12px -18px -20px;
            scroll-padding-inline: 18px;
        }
    }
</style>
