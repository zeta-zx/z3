<script lang="ts">
    import Icon from "$lib/components/Icon.svelte";
    import Cover from "$lib/components/Cover.svelte";
    import EqBars from "$lib/components/EqBars.svelte";
    import LyricsView from "$lib/components/LyricsView.svelte";
    import ArtistLinks from "$lib/components/ArtistLinks.svelte";
    import {
        playerState,
        getUpcomingContext,
        removeFromQueue,
        moveInQueue,
        clearQueue,
        playFromQueue,
        playFromContext,
        setAutoplay,
        isRadioContext,
    } from "$lib/state/player.svelte";
    import { ui } from "$lib/state/ui.svelte";
    import { liquidGlass } from "$lib/liquid-glass";
    import { radioFrom, saveCurrentRadio, trackMenu, whyThisSong } from "$lib/actions";
    import { recommendationExplanation } from "$lib/playlist-recommendations";
    import { artistNames, formatTime } from "$lib/utils";
    import { flip } from "svelte/animate";
    import { fly } from "svelte/transition";
    import { prefersReducedMotion } from "svelte/motion";
    import type { Song } from "$lib/schema";

    let { embedded = false }: { embedded?: boolean } = $props();
    const upcoming = $derived(getUpcomingContext(60));
    const track = $derived(playerState.currentTrack);

    let dragFrom = $state<number | null>(null);
    let dragOver = $state<number | null>(null);
</script>

{#snippet row(song: Song, onplay: () => void, extra?: { remove?: () => void; index?: number })}
    <div
        class="q-row"
        role="listitem"
        class:drop={extra?.index !== undefined && dragOver === extra.index}
        draggable={extra?.index !== undefined}
        ondragstart={() => (dragFrom = extra?.index ?? null)}
        ondragover={(e) => {
            if (dragFrom === null || extra?.index === undefined) return;
            e.preventDefault();
            dragOver = extra.index;
        }}
        ondragend={() => (dragFrom = dragOver = null)}
        ondrop={() => {
            if (dragFrom !== null && dragOver !== null && dragFrom !== dragOver) moveInQueue(dragFrom, dragOver);
            dragFrom = dragOver = null;
        }}
    >
        <button class="q-cover" aria-label="Play {song.title}" onclick={onplay}>
            <Cover thumbnails={song.thumbnails} title={song.title} size={42} radius="var(--r-xs)" />
        </button>
        <span class="q-text">
            <button
                class="q-title ellipsis"
                title={song.title}
                onclick={onplay}
                oncontextmenu={(e) => ui.openMenu(e, trackMenu(song))}
            >{song.title}</button>
            <span class="q-artist ellipsis"><ArtistLinks artists={song.artists} providerHint={song.id.startsWith("js:") ? "js" : "yt"} /></span>
        </span>
        {#if extra?.remove}
            <button class="icon-btn sm q-x" title="Remove from queue" onclick={extra.remove}><Icon name="x" /></button>
        {:else}
            <span class="q-dur">{song.duration ? formatTime(song.duration) : ""}</span>
        {/if}
        {#if recommendationExplanation(song)}
            <button class="icon-btn sm" title="Why this song?" aria-label={`Why this song? ${song.title}`} onclick={() => whyThisSong(song)}><Icon name="info" /></button>
        {/if}
    </div>
{/snippet}

<aside class="panel" class:embedded class:lyric-panel={ui.sidePanel === 'lyrics'} aria-label={ui.sidePanel === 'lyrics' ? 'Lyrics' : 'Queue'} use:liquidGlass={{ enabled: ui.glassOn && !embedded, depth: 16, blur: 11 }} transition:fly={{ x: 24, duration: ui.lite || prefersReducedMotion.current ? 0 : 245, opacity: 0.2 }}>
    <header>
        <div class="segmented">
            <button aria-pressed={ui.sidePanel === "queue"} onclick={() => (ui.sidePanel = "queue")}>
                <Icon name="list-music" /> Queue
            </button>
            <button aria-pressed={ui.sidePanel === "lyrics"} onclick={() => (ui.sidePanel = "lyrics")}>
                <Icon name="mic-vocal" /> Lyrics
            </button>
        </div>
        <button class="icon-btn sm" title="Close" onclick={() => { ui.sidePanel = null; ui.save(); }}>
            <Icon name="x" />
        </button>
    </header>

    {#if ui.sidePanel === "lyrics"}
        <div class="lyrics-wrap">
            {#if track}
                <LyricsView compact />
            {:else}
                <div class="empty"><Icon name="mic-vocal" /><p>Play something to see its lyrics.</p></div>
            {/if}
        </div>
    {:else}
        <div class="scroll">
            {#if track}
                <section>
                    <div class="sec-head">
                        <h4>Now playing</h4>
                        {#if isRadioContext()}
                            <button class="link" onclick={saveCurrentRadio}>Save this radio</button>
                        {/if}
                    </div>
                    <div class="q-row now">
                        <Cover thumbnails={track.thumbnails} title={track.title} size={48} radius="var(--r-xs)" />
                        <span class="q-text">
                            <span class="q-title ellipsis">{track.title}</span>
                            <span class="q-artist ellipsis"><ArtistLinks artists={track.artists} providerHint={track.id.startsWith("js:") ? "js" : "yt"} /></span>
                        </span>
                        <EqBars paused={playerState.paused} />
                        {#if recommendationExplanation(track)}
                            <button class="icon-btn sm" title="Why this song?" aria-label="Why this song?" onclick={() => whyThisSong(track)}><Icon name="info" /></button>
                        {/if}
                    </div>
                </section>
            {/if}

            {#if playerState.upNext.length}
                <section>
                    <div class="sec-head">
                        <h4>Next in queue</h4>
                        <button class="link" onclick={clearQueue}>Clear</button>
                    </div>
                    <div role="list">
                        {#each playerState.upNext as song, i (song.id + ":" + i)}
                            <div animate:flip={{ duration: 250 }}>
                                {@render row(song, () => playFromQueue(i), { remove: () => removeFromQueue(i), index: i })}
                            </div>
                        {/each}
                    </div>
                </section>
            {/if}

            {#if upcoming.length}
                <section>
                    <h4>
                        Next from
                        <span class="ctx">
                            {#if isRadioContext()}<Icon name="radio" />{/if}
                            {playerState.currentPlaylist?.name}
                        </span>
                    </h4>
                    <div role="list">
                        {#each upcoming as song (song.id)}
                            <div animate:flip={{ duration: 250 }}>{@render row(song, () => playFromContext(song.id))}</div>
                        {/each}
                    </div>
                </section>
            {/if}

            <section class="autoplay">
                <div class="sec-head">
                    <h4><Icon name="infinity" /> Autoplay</h4>
                    <button
                        class="switch"
                        role="switch"
                        aria-checked={playerState.autoplay}
                        aria-label="Autoplay"
                        onclick={() => setAutoplay(!playerState.autoplay)}
                    ></button>
                </div>
                {#if playerState.offlineRadio}
                    <p class="hint">Playing songs available offline.</p>
                {:else if playerState.autoplay}
                    {#if playerState.repeat === "all" && playerState.currentPlaylist && !isRadioContext()}
                        <p class="hint">Repeat is on, so “{playerState.currentPlaylist.name}” will loop. Turn repeat off to let Autoplay take over at the end.</p>
                    {:else if playerState.autoplayExhausted && playerState.autoplaySeed}
                        <p class="hint">No more close matches for “{playerState.autoplaySeed.title}”.</p>
                    {:else if playerState.autoplayTracks.length}
                        <p class="hint">Similar to “{playerState.autoplaySeed?.title}”, when your queue ends.</p>
                        <div role="list">
                            {#each playerState.autoplayTracks.slice(0, 10) as song (song.id)}
                                {@render row(song, () => radioFrom(song))}
                            {/each}
                        </div>
                    {:else}
                        <p class="hint">When your queue runs out, Zeta keeps playing songs like the ones you're listening to.</p>
                    {/if}
                {:else}
                    <p class="hint">Playback stops when the queue ends.</p>
                {/if}
                {#if !playerState.offlineRadio}
                    <button class="link" onclick={() => radioFrom(track ?? undefined, true)}>Start offline radio</button>
                {/if}
            </section>

            {#if !track}
                <div class="empty"><Icon name="list-music" /><h3>Your queue is empty</h3><p>Right-click any song → Add to queue.</p></div>
            {/if}
        </div>
    {/if}
</aside>

<style>
    .panel.embedded { grid-area:inspector; position:relative; inset:auto; width:auto; min-height:0; border-radius:12px; background:#16151a; box-shadow:none; backdrop-filter:none; }
    .panel.embedded.lyric-panel { background:linear-gradient(150deg, color-mix(in srgb, var(--art-1) 19%, #18171a), #151419 76%); }
    .embedded .lyrics-wrap { padding-inline:18px; }
    /* Below the desktop minimum the panel floats over the workspace. */
    @media (width < 880px) {
        .panel.embedded { position:absolute; z-index:80; top:calc(var(--workspace-bar-h) + 8px); right:10px; bottom:92px; width:min(340px,calc(100vw - 20px)); box-shadow:0 16px 50px #0009; }
    }
    @media (min-width:880px) and (max-height:720px) {
        .panel.embedded header { padding:10px 10px 6px 12px; }
        .panel.embedded .scroll { padding-bottom:14px; }
        .panel.embedded section { margin-top:10px; }
        .panel.embedded .q-row { padding-block:4px; }
        .panel.embedded .autoplay { margin-top:14px; padding-top:10px; }
    }
    .panel {
        position: fixed;
        z-index: 40;
        top: calc(var(--titlebar-h) + 78px);
        right: 16px;
        bottom: 104px;
        display: flex;
        flex-direction: column;
        width: min(var(--panel-w), calc(100vw - 32px));
        border-radius: 28px;
        background: rgb(16 13 24 / 0.62);
        backdrop-filter: blur(30px) saturate(1.8);
        -webkit-backdrop-filter: blur(30px) saturate(1.8);
        border: 1px solid rgb(255 255 255 / 0.1);
        box-shadow: 0 30px 70px -20px rgb(0 0 0 / 0.75), inset 0 1px 0 rgb(255 255 255 / 0.07);
        overflow: hidden;
    }
    header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 12px 10px 14px;
    }
    .scroll {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        padding: 0 8px 24px;
    }
    .lyrics-wrap {
        flex: 1;
        min-height: 0;
        padding: 0 18px;
    }
    section {
        margin-top: 14px;
    }
    h4 {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 0 8px 6px;
        font-size: 14px;
        font-weight: 700;
        min-width: 0;
    }
    h4 :global(svg) {
        width: 15px;
        height: 15px;
    }
    .ctx {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        color: var(--text-2);
        font-weight: 600;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .sec-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding-right: 8px;
    }
    .sec-head h4 {
        padding-bottom: 6px;
    }
    .link {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--text-2);
    }
    .link:hover {
        color: var(--text);
        text-decoration: underline;
    }
    .q-row {
        display: flex;
        align-items: center;
        gap: 11px;
        padding: 6px 8px;
        border-radius: var(--r-sm);
        transition: background 0.18s;
    }
    .q-row:hover {
        background: var(--surface-2);
    }
    .q-row.drop {
        box-shadow: inset 0 2px 0 var(--accent);
    }
    .q-row[draggable="true"] {
        cursor: grab;
    }
    .q-row.now {
        background: color-mix(in srgb, var(--accent) 10%, transparent);
    }
    .now .q-title {
        color: var(--accent);
    }
    .q-text {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
    }
    .q-title {
        display: block;
        width: 100%;
        font-weight: 550;
        font-size: 13.5px;
        text-align: left;
    }
    .q-cover {
        display: flex;
        flex: 0 0 auto;
        border-radius: var(--r-xs);
    }
    .q-cover:focus-visible,
    .q-title:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
    }
    .q-artist {
        font-size: 12.5px;
        color: var(--text-2);
    }
    .q-dur {
        font-size: 12px;
        color: var(--text-3);
        font-variant-numeric: tabular-nums;
    }
    .q-x {
        opacity: 0;
    }
    .q-row:hover .q-x {
        opacity: 1;
    }
    .hint {
        padding: 0 8px 8px;
        font-size: 12.5px;
        color: var(--text-3);
    }
    .autoplay {
        margin-top: 22px;
        padding-top: 14px;
        border-top: 1px solid var(--border);
    }
    .empty {
        padding: 40px 12px;
    }
    @media (pointer: coarse) {
        .q-x { opacity: 1; }
    }
</style>
