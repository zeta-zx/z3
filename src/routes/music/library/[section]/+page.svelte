<script lang="ts">
    import Cover from '$lib/components/Cover.svelte';
    import Icon from '$lib/components/Icon.svelte';
    import TrackList from '$lib/components/TrackList.svelte';
    import { libraryState } from '$lib/state/library.svelte';
    import { addTracksToQueue, playPlaylist } from '$lib/state/player.svelte';
    import { toasts } from '$lib/state/toast.svelte';
    import { ui } from '$lib/state/ui.svelte';
    import { filterLibrary, filterLibraryGroups, indexLibrary, parseSmartLibraryViews, type LibrarySort, type SmartLibraryView } from '$lib/library-views';
    import { formatLongDuration } from '$lib/utils';
    import type { PageProps } from './$types';

    const VIEWS_KEY = 'zeta:smart-library-views';
    let { data }: PageProps = $props();
    let filter = $state('');
    let sort = $state<LibrarySort>('library');
    let selected = $state<string | null>(null);
    let visibleGroups = $state(48);
    let offline = $state(false);
    let favourites = $state(false);
    let appliedView = $state<string | null>(null);
    let views = $state(readViews());
    const kind = $derived(data.section);
    const info = {
        songs: { title: 'Songs', icon: 'music-2', empty: 'Add songs to Favourites or a playlist to see them here.' },
        albums: { title: 'Albums', icon: 'disc-3', empty: 'Albums appear when your saved tracks have album information.' },
        artists: { title: 'Artists', icon: 'mic-vocal', empty: 'Artists from your saved music appear here.' },
        downloads: { title: 'Downloads', icon: 'download', empty: 'Download a track to play it without an internet connection.' },
    } as const;
    const meta = $derived(info[kind]);
    const indexed = $derived(indexLibrary(libraryState.tracks.values()));
    const allGroups = $derived(kind === 'albums' ? indexed.albums : kind === 'artists' ? indexed.artists : []);
    const group = $derived(allGroups.find(({ key }) => key === selected));
    const groupIds = $derived(group ? new Set(group.tracks.map(({ id }) => id)) : undefined);
    const favouriteIds = $derived(favourites ? new Set(libraryState.favourites?.tracks.map(({ id }) => id)) : undefined);
    const showGroups = $derived((kind === 'albums' || kind === 'artists') && !group);
    const groups = $derived(showGroups ? filterLibraryGroups(allGroups, filter) : []);
    const tracks = $derived(showGroups ? [] : filterLibrary(indexed.entries, filter, sort, kind === 'downloads' || offline, groupIds ?? favouriteIds));
    const heading = $derived(group?.title ?? meta.title);
    const totalDuration = $derived(tracks.reduce((seconds, track) => seconds + (track.duration || 0), 0));

    function readViews() {
        try { return parseSmartLibraryViews(localStorage.getItem(VIEWS_KEY)); }
        catch { return []; }
    }

    function open(key: string | null) {
        selected = key;
        filter = '';
        visibleGroups = 48;
    }

    function play(index = 0) {
        playPlaylist({ id: `view:${kind}:${group?.key ?? 'all'}`, name: heading, tracks: [...tracks], createdAt: 0, isProtected: true }, index);
    }

    function queue() {
        if (!tracks.length) return;
        addTracksToQueue(tracks);
        toasts.success(`Added ${tracks.length} ${tracks.length === 1 ? 'song' : 'songs'} to playback`);
    }

    function writeViews(next: SmartLibraryView[]) {
        try { localStorage.setItem(VIEWS_KEY, JSON.stringify(next)); }
        catch { toasts.error('Could not save this view on this device.'); return false; }
        views = next;
        return true;
    }

    async function saveView() {
        if (views.length >= 24) { toasts.info('Remove a saved view before adding another.'); return; }
        const name = (await ui.prompt('Save a smart view', {
            value: filter.trim() || (offline ? 'Offline music' : favourites ? 'Favourites' : 'All songs'),
            confirmLabel: 'Save view',
        }))?.trim().slice(0, 48);
        if (!name) return;
        const view = { id: crypto.randomUUID(), name, filter, sort, offline, favourites };
        if (writeViews([...views, view])) appliedView = view.id;
    }

    function applyView(view: SmartLibraryView) {
        appliedView = view.id;
        filter = view.filter; sort = view.sort; offline = view.offline; favourites = view.favourites;
    }

    async function removeView() {
        const current = views.find(({ id }) => id === appliedView);
        if (!current || !await ui.confirm(`Remove “${current.name}”?`, { message: 'This removes the saved filter, not any songs.', confirmLabel: 'Remove view' })) return;
        if (writeViews(views.filter(({ id }) => id !== current.id))) appliedView = null;
    }
</script>

<section class="page catalogue">
    <header class="header">
        <div class="heading">
            {#if group}<button class="back" type="button" onclick={() => open(null)}><Icon name="chevron-left" /> All {meta.title.toLowerCase()}</button>{/if}
            <h1>{heading}</h1>
            {#if !libraryState.loading}
                <p class="muted">{showGroups ? `${groups.length} ${meta.title.toLowerCase()}` : `${tracks.length} ${tracks.length === 1 ? 'track' : 'tracks'}${totalDuration ? ' · ' + formatLongDuration(totalDuration) : ''}`}</p>
            {/if}
        </div>
        <div class="filter"><Icon name="search" />
            <input type="search" value={filter} maxlength="160" oninput={(e) => { filter = e.currentTarget.value; visibleGroups = 48; appliedView = null; }}
                aria-label="Filter this library view" placeholder={showGroups ? `Filter ${meta.title.toLowerCase()}` : 'Filter music'} autocomplete="off" />
        </div>
    </header>

    {#if !showGroups && !libraryState.loading}
        <div class="actions">
            <div class="view-buttons">
                <button type="button" class="btn btn-primary" disabled={!tracks.length} onclick={() => play()}><Icon name="play" /> Play</button>
                <button type="button" class="btn" disabled={!tracks.length} onclick={queue}><Icon name="list-end" /> Queue</button>
            </div>
            {#if kind === 'songs'}
                <div class="smart-controls">
                    <button type="button" class="chip" aria-pressed={offline} onclick={() => { offline = !offline; appliedView = null; }}><Icon name="download" /> Offline only</button>
                    <button type="button" class="chip" aria-pressed={favourites} onclick={() => { favourites = !favourites; appliedView = null; }}><Icon name="heart" /> Favourites</button>
                    <button type="button" class="chip" onclick={saveView}><Icon name="bookmark-plus" /> Save view</button>
                </div>
            {/if}
            {#if tracks.length}
                <label class="sort"><span>Sort</span>
                    <select bind:value={sort} onchange={() => appliedView = null} aria-label="Sort tracks">
                        <option value="library">Library order</option><option value="title">Song title</option>
                        <option value="artist">Artist</option><option value="longest">Duration</option>
                    </select>
                </label>
            {/if}
        </div>
    {/if}
    {#if kind === 'songs' && views.length}
        <div class="smart-controls saved" aria-label="Saved smart views">
            <span>Smart views</span>
            {#each views as view (view.id)}
                <button type="button" class="chip" aria-pressed={appliedView === view.id} onclick={() => applyView(view)}>{view.name}</button>
            {/each}
            {#if appliedView}<button type="button" class="chip remove-view" onclick={removeView}>Remove selected view</button>{/if}
        </div>
    {/if}

    {#if libraryState.loading}
        <div class="empty-state" role="status"><Icon name="loader-circle" /> Loading library…</div>
    {:else if showGroups && groups.length}
        <div class="group-grid">
            {#each groups.slice(0, visibleGroups) as item (item.key)}
                <button class="group-card" type="button" onclick={() => open(item.key)}>
                    <Cover thumbnails={item.thumbnails} title={item.title} size={48} radius={kind === 'artists' ? '50%' : '10px'} />
                    <span class="group-copy"><strong class="ellipsis">{item.title}</strong>
                        <small class="ellipsis">{item.subtitle || `${item.tracks.length} ${item.tracks.length === 1 ? 'track' : 'tracks'}`}</small></span>
                    <Icon name="chevron-right" />
                </button>
            {/each}
        </div>
        {#if groups.length > visibleGroups}<button class="btn load" type="button" onclick={() => visibleGroups += 48}>Show more</button>{/if}
    {:else if tracks.length}
        <TrackList {tracks} onplay={play} showAlbum={false} compact />
    {:else}
        <div class="empty-state">
            <span class="empty-icon"><Icon name={filter ? 'search-x' : meta.icon} /></span>
            <strong>{filter ? 'No matches' : `No ${showGroups ? meta.title.toLowerCase() : 'tracks'} yet`}</strong>
            <p class="muted">{filter ? 'Try a different search.' : meta.empty}</p>
            {#if !filter}<a class="btn" href="/music/search"><Icon name="search" /> Find music</a>{/if}
        </div>
    {/if}
</section>

<style>
    .catalogue { max-width:1100px; padding-top:7px; }
    .header { display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px; margin-bottom:13px; }
    .heading { display:grid; gap:5px; min-width:0; }
    .heading h1 { font-size:clamp(30px,3vw,38px); font-weight:680; letter-spacing:-.035em; line-height:1.1; overflow-wrap:anywhere; }
    .heading p { margin:0; }
    .back { display:flex; align-items:center; gap:4px; border:0; background:none; padding:0; color:var(--accent); font-size:12px; }
    .back :global(svg), .filter :global(svg), .actions :global(svg) { width:15px; height:15px; flex:none; }
    .filter { display:flex; align-items:center; gap:7px; width:min(100%,195px); border-radius:7px; border:1px solid var(--border); padding:0 9px; min-height:31px; background:rgb(255 255 255 / .035); color:var(--text-2); font-size:13px; }
    .filter:focus-within { border-color:var(--accent); }
    .filter input { background:none; border:0; color:var(--text); font:inherit; outline:none; min-width:0; flex:1; }
    .actions { display:flex; gap:8px; align-items:center; flex-wrap:wrap; border-bottom:1px solid var(--border); padding-bottom:9px; margin-bottom:7px; }
    .view-buttons { display:flex; gap:6px; }
    .actions .btn { font-size:12px; min-height:30px; padding:5px 9px; border-radius:7px; }
    .actions .btn-primary { box-shadow:none; }
    .sort { display:flex; align-items:center; gap:6px; margin-left:auto; color:var(--text-2); font-size:11px; }
    .sort select { border:1px solid var(--border); border-radius:6px; color:var(--text); background:var(--bg-raised); font:inherit; padding:6px; }
    .smart-controls { display:flex; flex-wrap:wrap; align-items:center; gap:5px; }
    .smart-controls.saved { color:var(--text-3); font-size:11px; margin:1px 0 8px; }
    .smart-controls.saved > span { margin-right:3px; }
    .chip { display:flex; align-items:center; gap:5px; border:1px solid transparent; border-radius:6px; background:transparent; color:var(--text-2); font-size:12px; padding:6px 7px; max-width:100%; overflow-wrap:anywhere; }
    .chip :global(svg) { width:13px; height:13px; flex:none; }
    .chip:hover { color:var(--text); background:rgb(255 255 255 / .06); }
    .chip[aria-pressed="true"] { color:var(--accent); background:var(--accent-soft); }
    .saved .chip { border-color:var(--border); }
    .remove-view { color:var(--text-3); }
    .group-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,230px),1fr)); gap:9px; }
    .group-card { display:flex; gap:10px; align-items:center; text-align:left; min-width:0; min-height:70px; padding:8px; border:1px solid var(--border); border-radius:14px; color:var(--text); background:rgb(255 255 255 / .035); }
    .group-card:hover { background:var(--accent-soft); }
    .group-card > :global(svg) { width:15px; height:15px; flex:none; color:var(--text-3); }
    .group-copy { min-width:0; flex:1; display:grid; gap:4px; }
    .group-copy small { color:var(--text-2); font-size:12px; }
    .empty-state { display:grid; justify-items:center; gap:12px; padding:60px 15px; text-align:center; }
    .empty-icon { display:grid; place-items:center; width:53px; height:53px; border-radius:17px; background:var(--accent-soft); color:var(--accent); }
    .load { display:flex; margin:14px auto; }
</style>
