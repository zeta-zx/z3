<script lang="ts">
    /**
     * The floating player island. Compact by default (art, title, play/next);
     * expands on hover/focus into full transport, seek bar and tools. Its glow
     * breathes with the music, and its artwork morphs into the full player.
     */
    import Icon from "$lib/components/Icon.svelte";
    import { goto } from "$app/navigation";
    import { isLiveRadio } from "$lib/live-radio";
    import Cover from "$lib/components/Cover.svelte";
    import Slider from "$lib/components/Slider.svelte";
    import LyricText from "$lib/components/LyricText.svelte";
    import ArtistLinks from "$lib/components/ArtistLinks.svelte";
    import { lyricsState } from "$lib/state/lyrics.svelte";
    import {
        playerState,
        togglePlay,
        nextTrack,
        previousTrack,
        isNextTrackAvailable,
        isPreviousTrackAvailable,
        toggleShuffle,
        cycleRepeat,
        seek,
        setVolume,
        toggleMute,
        isRadioContext,
    } from "$lib/state/player.svelte";
    import { libraryState } from "$lib/state/library.svelte";
    import { wayship } from "$lib/state/wayship.svelte";
    import { peers } from "$lib/state/peers.svelte";
    import { ui, type MenuItem } from "$lib/state/ui.svelte";
    import { toasts } from "$lib/state/toast.svelte";
    import { trackMenu } from "$lib/actions";
    import { analyser } from "$lib/audio/analyser";
    import { sendArt, receiveArt } from "$lib/transitions";
    import { artistNames, formatTime } from "$lib/utils";
    import { slide } from "svelte/transition";
    import AirPlayButton from "$lib/components/AirPlayButton.svelte";
    import GlassMaterial from "./GlassMaterial.svelte";
    import type { Song } from "$lib/schema";

    let { docked = false }: { docked?: boolean } = $props();

    // A guest acting as a remote control (connected, not playing out loud) shows
    // and controls the other device's playback. The transport functions route
    // their commands there through the player's remote-control hook.
    const remote = $derived(
        !peers.following && peers.remote?.song && peers.links.some((link) => !link.host && link.connected && link.mode === "remote")
            ? peers.remote
            : null,
    );
    const track = $derived(remote?.song ?? playerState.currentTrack);
    const live = $derived(isLiveRadio(track?.id));
    const paused = $derived(remote ? remote.paused : playerState.paused);
    const time = $derived(remote ? remote.position : playerState.currentTime);
    const duration = $derived(remote ? remote.duration : playerState.duration);
    const volume = $derived(remote ? remote.volume : playerState.muted ? 0 : playerState.volume);
    const loading = $derived(!remote && playerState.isLoading);
    const hasNext = $derived(!!remote || isNextTrackAvailable());
    const radioAction = $derived(paused ? "Tune in" : "Stop radio");
    const fav = $derived(track ? libraryState.isFavourite(track.id) : false);
    const pct = $derived(duration ? (time / duration) * 100 : 0);
    let volumeOpen = $state(false);
    const volumeIcon = $derived(volume === 0 ? "volume-x" : volume < 0.4 ? "volume-1" : "volume-2");

    let glowEl = $state<HTMLDivElement>();
    let capsuleEl = $state<HTMLDivElement>();
    let lastLv = -1;
    let hovered = $state(false);
    let focused = $state(false);
    let pinned = $state(false);
    let leaveTimer: ReturnType<typeof setTimeout>;
    const expanded = $derived(!!track && (hovered || focused || pinned || !!ui.menu));

    function openPlayer() {
        if (live) void goto("/music/radio");
        else ui.openNowPlaying();
    }

    function enter() {
        clearTimeout(leaveTimer);
        hovered = true;
    }
    function leave() {
        clearTimeout(leaveTimer);
        leaveTimer = setTimeout(() => (hovered = false), 450);
    }

    // The glow follows the music's loudness and kicks. Lite mode has no glow or
    // pulse, so it doesn't subscribe: the audio analysis loop can then stop.
    $effect(() => {
        if (ui.lite || docked) {
            if (capsuleEl) capsuleEl.style.scale = "";
            return;
        }
        return analyser.subscribe((f) => {
            if (!glowEl) return;
            // Always softly lit while there's a track; kicks flare it up.
            const energy = Math.min(1, f.level * 1.4 + f.beat * 1.1 + f.bass * 0.5);
            const lv = playerState.currentTrack ? (playerState.paused ? 0.3 : 0.5 + energy * 0.5) : 0;
            if (Math.abs(lv - lastLv) < 0.01) return;
            lastLv = lv;
            // opacity/scale only: composited, no repaint of the glass. The whole
            // capsule pulses so the glow always hugs its edges.
            glowEl.style.opacity = lv.toFixed(3);
            if (capsuleEl) capsuleEl.style.scale = playerState.paused ? "1" : (1 + energy * 0.022).toFixed(4);
        });
    });

    function sleepMenu(anchor: Element) {
        const set = (v: number | "track" | null, msg: string) => () => {
            ui.sleepAt = typeof v === "number" ? Date.now() + v * 60_000 : v;
            toasts.info(msg);
        };
        const items: MenuItem[] = [
            { label: "15 minutes", icon: "timer", action: set(15, "Sleep timer: 15 minutes") },
            { label: "30 minutes", icon: "timer", action: set(30, "Sleep timer: 30 minutes") },
            { label: "45 minutes", icon: "timer", action: set(45, "Sleep timer: 45 minutes") },
            { label: "1 hour", icon: "timer", action: set(60, "Sleep timer: 1 hour") },
            ...(!live ? [{ label: "End of this track", icon: "disc-3", checked: ui.sleepAt === "track", action: set("track", "Stopping after this track") }] : []),
            ...(ui.sleepAt ? [{ separator: true }, { label: "Turn off", icon: "x", action: set(null, "Sleep timer off") }] : []),
        ];
        ui.openMenuAt(anchor, items);
    }

    function deviceMenu(): MenuItem[] {
        const devices = wayship.orderedPeers.filter(peer => peer.meta?.playbackTransfer === 1 && !peers.links.some(l => l.wayshipPeerId === peer.peer_id && l.mode !== "sync"));
        if (!devices.length || remote || live) return [];
        return [{ label: "Move playback to…", icon: "headphones", submenu: devices.map(peer => ({
            label: peer.device_name, action: () => wayship.sendPlaybackTransfer(peer.peer_id, "playback").catch(error => toasts.error(error)),
        })) }];
    }

    function desktopMenu(anchor: Element, song: Song) {
        ui.openMenuAt(anchor, [
            ...(!live ? [
                { label: "Shuffle", icon: "shuffle" as const, checked: playerState.shuffle, action: toggleShuffle },
                { label: `Repeat · ${playerState.repeat}`, icon: "repeat" as const, action: cycleRepeat },
            ] : []),
            ...deviceMenu(),
            { label: "Visualizer", icon: "audio-waveform", action: () => ui.openNowPlaying("visualizer") },
            { label: "Sleep timer", icon: "moon", action: () => sleepMenu(anchor) },
            ...(!live ? [{ separator: true } as const, ...trackMenu(song, { playlist: playerState.currentPlaylist })] : []),
        ]);
    }

    let now = $state(Date.now());
    $effect(() => {
        if (typeof ui.sleepAt !== "number") return;
        const t = setInterval(() => (now = Date.now()), 1000);
        return () => clearInterval(t);
    });
    const sleepLeft = $derived(typeof ui.sleepAt === "number" ? Math.max(0, Math.ceil((ui.sleepAt - now) / 60000)) : null);
</script>

{#if docked}
    <div class="desktop-player" aria-label="Playback controls">
        <GlassMaterial enabled={ui.glassOn && !ui.nowPlayingOpen} />
        {#if track}
            <div class="controls">
                <div class="desktop-song">
                <button type="button" class="disc" aria-label={live ? "Open radio" : "Open now playing"} onclick={openPlayer}>
                    {#if live}<span class="radio-art"><Icon name="radio" /></span>
                    {:else}<Cover thumbnails={track.thumbnails} title={track.title} size={42} radius="10px" />{/if}
                </button>
                <button type="button" class="track-name" onclick={openPlayer} title={track.title}>
                    <strong class="ellipsis">{track.title}</strong>
                    <small class="ellipsis">{live ? loading ? "Tuning in…" : paused ? "Radio stopped" : "Live broadcast" : artistNames(track)}</small>
                </button>
                </div>
                <div class="desktop-transport">
                <div class="transport">
                    {#if !live || isPreviousTrackAvailable()}
                        <button type="button" class="icon-btn sm" title="Previous" aria-label="Previous" onclick={previousTrack}><Icon name="skip-back" /></button>
                    {/if}
                    <button type="button" class="desktop-play" title={live ? radioAction : paused ? "Play" : "Pause"} aria-label={live ? radioAction : paused ? "Play" : "Pause"} disabled={loading && !live} onclick={togglePlay}>
                        {#if loading && !live}<span class="spin"><Icon name="loader-circle" /></span>
                        {:else}<Icon name={live ? paused ? "play" : "square" : paused ? "play" : "pause"} />{/if}
                    </button>
                    {#if !live || hasNext}
                        <button type="button" class="icon-btn sm" title="Next" aria-label="Next" disabled={!hasNext} onclick={nextTrack}><Icon name="skip-forward" /></button>
                    {/if}
                </div>
                {#if !live}
                    <div class="desktop-seek">
                        <span>{formatTime(time)}</span>
                        <Slider value={time} max={duration || track.duration || 0} onchange={seek} format={formatTime} label="Playback position" />
                        <span>{formatTime(duration || track.duration || 0)}</span>
                    </div>
                {:else}<span class="live-tag"><span class="signal-dot" class:on={!paused && !loading}></span> Live radio</span>{/if}
                </div>
                <div class="desktop-tools">
                    {#if !live}
                        <button type="button" class="icon-btn sm desktop-fav" class:is-fav={fav} aria-pressed={fav} aria-label="Favourite" title="Favourite" onclick={() => libraryState.toggleFavourite(track)}><Icon name="heart" /></button>
                        <button type="button" class="icon-btn sm" class:on={ui.sidePanel === "lyrics"} aria-pressed={ui.sidePanel === "lyrics"} title="Lyrics (Y)" aria-label="Lyrics" onclick={() => ui.toggleSidePanel("lyrics")}><Icon name="mic-vocal" /></button>
                    {/if}
                    {@render queueControl()}
                    <details class="desktop-volume" bind:open={volumeOpen}>
                        <summary class="icon-btn sm" title="Volume" aria-label="Volume"><Icon name={volumeIcon} /></summary>
                        <div class="volume-flyout">
                            {#if volumeOpen && ui.glassOn}<GlassMaterial enabled radius={10} />{/if}
                            <button type="button" class="icon-btn sm" title="Mute" aria-label="Mute" onclick={toggleMute}><Icon name={volumeIcon} /></button>
                            <Slider value={volume} max={1} live onchange={setVolume} format={(v) => `${Math.round(v * 100)}%`} label="Volume" />
                        </div>
                    </details>
                    <button type="button" class="icon-btn sm" title="Player options" aria-label="Player options" onclick={(event) => desktopMenu(event.currentTarget, track)}><Icon name="ellipsis" /></button>
                </div>
            </div>
        {:else}
            <div class="desktop-idle">
                <span class="idle-mark" aria-hidden="true"><Icon name="music-2" /></span>
                <span><strong>Nothing playing</strong><small>Pick a track to start listening</small></span>
                <a class="icon-btn sm" href="/music/search" title="Search" aria-label="Search"><Icon name="search" /></a>
                {@render queueControl()}
            </div>
        {/if}
    </div>
{:else}
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    class="capsule"
    class:expanded
    class:live
    class:empty={!track}
    class:playing={track && !paused}
    class:remote={!!remote}
    bind:this={capsuleEl}
    onmouseenter={enter}
    onmouseleave={leave}
    onfocusin={() => (focused = true)}
    onfocusout={() => (focused = false)}
>
    <div class="glow" bind:this={glowEl} aria-hidden="true"></div>
    {#if track}
        <div class="main">
            <button class="art" title={live ? "Open live radio (F)" : "Open player (F)"} onclick={openPlayer}>
                {#if !ui.nowPlayingOpen}
                    <span class="art-inner" in:receiveArt={{ key: "art" }} out:sendArt={{ key: "art" }}>
                        {#key track.id}
                            {#if live}
                                <span class="radio-art" aria-hidden="true"><Icon name="radio" /></span>
                            {:else}
                                <Cover thumbnails={track.thumbnails} title={track.title} size="100%" radius="14px" />
                            {/if}
                        {/key}
                    </span>
                {/if}
            </button>

            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div
                class="info"
                role="button"
                tabindex="0"
                onclick={(e) => !(e.target as HTMLElement).closest("a") && openPlayer()}
                onkeydown={(e) => e.key === "Enter" && openPlayer()}
            >
                {#key track.id}
                    <span class="title ellipsis" title={track.title}>{track.title}</span>
                    {#if live}
                        <span class="artist radio-state">
                            <span class="signal-dot" class:on={!paused && !loading} aria-hidden="true"></span>
                            {loading ? "Tuning in…" : paused ? "Radio stopped" : "Live broadcast"}
                        </span>
                    {:else if !ui.lite && !expanded && !remote && lyricsState.synced && !paused}
                        <span class="ticker"><LyricText /></span>
                    {:else}
                    <span class="artist ellipsis">
                        <ArtistLinks artists={track.artists} providerHint={track.id.startsWith("js:") ? "js" : "yt"} />
                        {#if expanded && playerState.currentPlaylist}
                            <span class="ctx">
                                · <Icon name={isRadioContext() ? "radio" : "list-music"} /> {playerState.currentPlaylist.name}
                            </span>
                        {/if}
                    </span>
                    {/if}
                {/key}
            </div>

            {#if !live}
                <button class="icon-btn fav" class:is-fav={fav} title="Favourite" onclick={() => libraryState.toggleFavourite(track)}>
                    <Icon name="heart" />
                </button>
            {/if}
            {#if expanded && (!live || isPreviousTrackAvailable())}
                <button class="icon-btn" title="Previous" onclick={previousTrack}><Icon name="skip-back" /></button>
            {/if}
            <button class="play" title={live ? radioAction + " (Space)" : remote ? `Play/Pause on ${peers.links.find((link) => !link.host && link.connected && link.mode === "remote")?.deviceName || "other device"}` : "Play/Pause (Space)"} aria-label={live ? radioAction : undefined} disabled={loading && !live} onclick={togglePlay}>
                {#if loading}
                    <span class="spin"><Icon name="loader-circle" /></span>
                {:else}
                    <Icon name={paused ? "play" : live ? "square" : "pause"} />
                {/if}
            </button>
            {#if !live || hasNext}
                <button class="icon-btn" title="Next" disabled={!hasNext} onclick={nextTrack}><Icon name="skip-forward" /></button>
            {/if}
        </div>

        {#if expanded}
            <div class="more" transition:slide={{ duration: ui.lite ? 120 : 260 }}>
                {#if !live}
                    <div class="seek">
                        <span class="time">{formatTime(time)}</span>
                        <Slider value={time} max={duration || 0} onchange={seek} format={formatTime} disabled={!duration} label="Seek" />
                        <span class="time">{formatTime(duration || track.duration || 0)}</span>
                    </div>
                {/if}
                <div class="tools" class:radio-tools={live}>
                    <div class="group">
                        {#if live}
                            {@render queueControl()}
                            {@render visualizerControl()}
                        {:else}
                            <button class="icon-btn sm" class:on={playerState.shuffle} title="Shuffle (S)" onclick={toggleShuffle}><Icon name="shuffle" /></button>
                            <button class="icon-btn sm" class:on={playerState.repeat !== "off"} title="Repeat: {playerState.repeat} (R)" onclick={cycleRepeat}>
                                <Icon name={playerState.repeat === "one" ? "repeat-1" : "repeat"} />
                            </button>
                        {/if}
                        <button class="icon-btn sm" class:on={!!ui.sleepAt} title="Sleep timer" onclick={(e) => sleepMenu(e.currentTarget)}>
                            <Icon name="moon" />
                            {#if sleepLeft !== null}<span class="badge-n">{sleepLeft}</span>{/if}
                        </button>
                    </div>
                    {#if !live}
                        <div class="group">
                            <button class="icon-btn sm" class:on={ui.sidePanel === "lyrics"} title="Lyrics (Y)" onclick={() => ui.toggleSidePanel("lyrics")}><Icon name="mic-vocal" /></button>
                            {@render queueControl()}
                            {@render visualizerControl()}
                            <button class="icon-btn sm" title="More" onclick={(e) => ui.openMenuAt(e.currentTarget, [...deviceMenu(), ...trackMenu(track, { playlist: playerState.currentPlaylist })])}><Icon name="ellipsis" /></button>
                        </div>
                    {/if}
                    <div class="group vol">
                        <button class="icon-btn sm" title="Mute (M)" onclick={toggleMute}><Icon name={volumeIcon} /></button>
                        <Slider value={volume} max={1} live onchange={setVolume} format={(v) => `${Math.round(v * 100)}%`} label="Volume" />
                        {#if !remote}
                            <AirPlayButton />
                        {/if}
                        <button class="icon-btn sm" class:on={pinned} title={pinned ? "Unpin" : "Keep expanded"} onclick={() => (pinned = !pinned)}>
                            <Icon name={pinned ? "pin-off" : "pin"} />
                        </button>
                    </div>
                </div>
            </div>
        {:else if !live}
            <div class="line" style:transform="scaleX({(pct / 100).toFixed(4)})"></div>
        {/if}
    {:else}
        <a class="idle" href="/music/search">
            <span class="idle-mark">ζ</span>
            <span>Nothing playing — <strong>find something you love</strong></span>
            <Icon name="arrow-right" />
        </a>
    {/if}
</div>
{/if}

{#snippet queueControl()}
    <button class="icon-btn sm" class:on={ui.sidePanel === "queue"} title="Queue (Q)" onclick={() => ui.toggleSidePanel("queue")}><Icon name="list-music" /></button>
{/snippet}

{#snippet visualizerControl()}
    <button class="icon-btn sm" title="Visualizer (V)" onclick={() => ui.openNowPlaying("visualizer")}><Icon name="audio-waveform" /></button>
{/snippet}

<style>
    .desktop-player { container-type:inline-size; isolation:isolate; position:relative; z-index:60; margin:0 8px; border:1px solid var(--border); border-radius:23px; background:linear-gradient(140deg,#24212d,#17151e 70%); box-shadow:inset 0 1px rgb(255 255 255 / .10),0 7px 25px #0006; }
    .controls, .desktop-idle { position:relative; z-index:1; display:grid; align-items:center; gap:8px; min-height:60px; padding:8px 10px; }
    .controls { grid-template-columns:minmax(0,1fr) minmax(125px,32%) minmax(0,1fr); column-gap:12px; padding:5px 12px; }
    .desktop-song { display:flex; align-items:center; gap:10px; min-width:0; }
    .desktop-song .disc { flex:none; }
    .desktop-transport { display:grid; justify-items:center; align-content:center; gap:0; }
    .desktop-transport .desktop-seek { width:100%; }
    .desktop-tools { justify-self:end; }
    .disc { display:flex; width:42px; height:42px; background:transparent; border:0; padding:0; }
    .track-name { min-width:0; display:grid; gap:3px; text-align:left; padding:0; border:0; background:none; color:var(--text); }
    .track-name strong, .desktop-idle strong { font-size:13px; }
    .track-name small, .desktop-idle small { display:block; color:var(--text-2); font-size:11px; }
    .desktop-idle { grid-template-columns:auto minmax(0,1fr) auto auto; }
    .transport,.desktop-tools { display:flex; align-items:center; gap:2px; }
    .transport .icon-btn, .desktop-tools .icon-btn { width:28px; height:29px; }
    .desktop-tools .is-fav { color:var(--accent); }
    .desktop-tools .is-fav :global(svg) { fill:currentColor; }
    .desktop-play { display:grid; place-items:center; width:34px; height:34px; border-radius:50%; color:#14101c; background:var(--text); border:0; }
    .desktop-play :global(svg) { width:16px; height:16px; fill:currentColor; }
    .desktop-play:disabled { opacity:.6; }
    .desktop-play { transition:background .18s, scale .18s var(--ease-out); }
    .desktop-play:hover:not(:disabled) { background:var(--accent); scale:1.07; }
    .desktop-play:active:not(:disabled) { scale:.94; }
    .desktop-seek { display:flex; align-items:center; gap:6px; min-width:0; font-size:10px; font-variant-numeric:tabular-nums; color:var(--text-2); }
    .desktop-seek > span { flex:none; }
    .live-tag { white-space:nowrap; color:var(--accent); font-size:11px; }
    .desktop-volume { position:relative; }
    .desktop-volume summary { list-style:none; cursor:pointer; }
    .desktop-volume summary::-webkit-details-marker { display:none; }
    .volume-flyout { position:absolute; right:-26px; bottom:calc(100% + 24px); width:154px; padding:6px 9px; display:flex; gap:5px; align-items:center; border-radius:10px; background:#262232; border:1px solid var(--border); box-shadow:0 9px 22px #0008; animation:volume-in .17s var(--ease-out) both; }
    .volume-flyout > :global(button), .volume-flyout > :global(.slider) { position:relative; }
    .volume-flyout::after { content:""; position:absolute; top:100%; right:35px; width:11px; height:6px; background:#262232; clip-path:polygon(0 0,100% 0,50% 100%); }
    @keyframes volume-in { from { opacity:0; translate:0 4px; } }
    /* Compact desktop: one row with transport and seek stacked in the middle,
       so the seek keeps a usable width instead of being squeezed by the sides. */
    @container (max-width:760px) {
        .controls { grid-template-columns:minmax(0,1fr) minmax(150px,34%) auto; column-gap:10px; padding-inline:10px; }
        .desktop-song .disc { width:36px; height:36px; }
        .desktop-seek { gap:4px; font-size:9px; }
        .desktop-song { gap:8px; }
    }
    @container (max-width:600px) {
        .controls { grid-template-columns:minmax(0,1fr) minmax(120px,32%) auto; column-gap:8px; }
        .desktop-song { gap:6px; }
        .desktop-fav { display:none; }
    }
    @container (max-width:430px) {
        .controls { padding-inline:7px; gap:5px; }
        .transport .icon-btn, .desktop-tools .icon-btn { width:24px; }
        .desktop-song .disc { width:32px; height:32px; overflow:hidden; border-radius:8px; }
        .desktop-seek > span:last-child { display:none; }
    }
    .desktop-song .disc :global(.cover) { max-width:100%; max-height:100%; }
    /* Short desktop windows: trim the docked player vertically. */
    @media (min-width:880px) and (max-height:720px) {
        .controls { min-height:54px; padding-block:4px; }
        .desktop-song .disc { width:38px; height:38px; }
    }
    .radio-art {
        width: 100%;
        height: 100%;
        display: grid;
        place-items: center;
        border-radius: 14px;
        background: rgba(164, 126, 255, .18);
        color: #dbc5ff;
    }
    .capsule {
        position: fixed;
        left: 50%;
        bottom: 18px;
        translate: -50% 0;
        z-index: 60;
        width: min(500px, calc(100vw - 28px));
        padding: 8px;
        border-radius: 32px;
        background: rgb(16 13 24 / 0.6);
        backdrop-filter: blur(30px) saturate(1.8);
        -webkit-backdrop-filter: blur(30px) saturate(1.8);
        border: 1px solid rgb(255 255 255 / 0.1);
        box-shadow:
            0 24px 60px -18px rgb(0 0 0 / 0.75),
            inset 0 1px 0 rgb(255 255 255 / 0.08);
        transition:
            width 0.55s var(--ease-spring),
            border-radius 0.45s var(--ease-out),
            background 0.3s;
        animation: capsule-in 0.9s var(--ease-spring) both;
    }
    /* The music-reactive halo: a static glow whose opacity/scale are driven per
       frame from script (compositor-only properties). */
    .glow {
        position: absolute;
        inset: -1px;
        z-index: -1;
        border-radius: inherit;
        /* an accent rim plus a tight and a wide halo */
        border: 1.5px solid color-mix(in srgb, var(--accent) 75%, transparent);
        box-shadow:
            0 0 18px 1px color-mix(in srgb, var(--accent) 85%, transparent),
            0 0 60px 12px color-mix(in srgb, var(--accent) 45%, transparent);
        opacity: 0;
        will-change: opacity;
        pointer-events: none;
    }
    @keyframes capsule-in {
        from {
            opacity: 0;
            transform: translateY(30px) scale(0.85);
        }
    }
    .capsule.expanded {
        width: min(780px, calc(100vw - 28px));
        border-radius: 28px;
        background: rgb(16 13 24 / 0.72);
    }
    .capsule.live {
        width: min(352px, calc(100vw - 28px));
    }
    .capsule.live.expanded {
        width: min(444px, calc(100vw - 28px));
    }
    .capsule.live .glow {
        border-color: color-mix(in srgb, var(--accent) 35%, transparent);
        box-shadow: 0 3px 26px -8px color-mix(in srgb, var(--accent) 45%, transparent);
    }
    .radio-state {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    .signal-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--text-3);
        flex: none;
    }
    .signal-dot.on { background: #99dbb7; }
    .radio-tools {
        padding: 5px 0 1px;
        border-top: 1px solid rgb(255 255 255 / .08);
        margin-top: 3px;
    }
    .radio-tools .vol { width: min(184px, 53%); }
    .capsule.empty {
        width: auto;
    }

    .main {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    .art {
        position: relative;
        width: 48px;
        height: 48px;
        border-radius: 14px;
        flex-shrink: 0;
        transition: width 0.45s var(--ease-spring), height 0.45s var(--ease-spring);
    }
    .expanded .art {
        width: 56px;
        height: 56px;
    }
    .art-inner {
        display: block;
        width: 100%;
        height: 100%;
        border-radius: 14px;
        box-shadow: 0 6px 16px -6px rgb(0 0 0 / 0.8);
    }
    .playing .art-inner {
        animation: breathe 3.2s ease-in-out infinite;
    }
    @keyframes breathe {
        50% {
            transform: scale(1.04);
        }
    }
    .info {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        padding: 0 6px;
        text-align: left;
    }
    .title {
        max-width: 100%;
        font-weight: 700;
        font-size: 14.5px;
        animation: text-in 0.45s var(--ease-out);
    }
    .artist {
        max-width: 100%;
        font-size: 12.5px;
        color: var(--text-2);
        animation: text-in 0.45s 0.05s var(--ease-out) both;
    }
    .ticker {
        position: relative;
        display: block;
        width: 100%;
        height: 17px;
        overflow: hidden;
        font-size: 12.5px;
        font-weight: 600;
        color: color-mix(in srgb, var(--accent) 70%, white);
    }
    .ctx {
        color: var(--text-3);
    }
    .ctx :global(svg) {
        width: 11px;
        height: 11px;
        vertical-align: -1px;
    }
    @keyframes text-in {
        from {
            opacity: 0;
            transform: translateY(6px);
        }
    }
    .fav.is-fav {
        color: var(--accent);
    }
    .fav.is-fav :global(svg) {
        fill: currentColor;
        animation: pop 0.45s var(--ease-spring);
    }
    @keyframes pop {
        0% {
            transform: scale(0.6);
        }
        60% {
            transform: scale(1.25);
        }
    }
    .play {
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        border-radius: 50%;
        background: var(--text);
        color: #0b0913;
        flex-shrink: 0;
        transition: transform 0.3s var(--ease-spring), background 0.3s;
    }
    .play :global(svg) {
        width: 19px;
        height: 19px;
        fill: currentColor;
    }
    .play .spin :global(svg) {
        fill: none;
    }
    .play:hover:not(:disabled) {
        transform: scale(1.08);
        background: #fff;
    }
    .play:active:not(:disabled) {
        transform: scale(0.92);
    }

    /* Progress is a full-width bar scaled horizontally: transform is composited,
       whereas animating width would re-layout and repaint every tick. */
    .line {
        position: absolute;
        left: 22px;
        right: 22px;
        bottom: 3px;
        height: 2px;
        border-radius: 2px;
        background: var(--accent);
        box-shadow: 0 0 8px var(--accent);
        transform-origin: left center;
        transition: transform 0.3s linear;
    }

    .more {
        padding: 4px 6px 0;
    }
    .seek {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 6px 4px 2px;
    }
    .time {
        width: 38px;
        font-size: 11px;
        font-weight: 600;
        color: var(--text-3);
        font-variant-numeric: tabular-nums;
        text-align: center;
        flex-shrink: 0;
    }
    .tools {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 2px 0 2px;
    }
    .group {
        display: flex;
        align-items: center;
        gap: 2px;
    }
    .vol {
        width: 200px;
    }
    .badge-n {
        position: absolute;
        top: -2px;
        right: -4px;
        min-width: 15px;
        height: 15px;
        padding: 0 3px;
        border-radius: 8px;
        background: var(--accent);
        color: var(--on-accent);
        font-size: 9px;
        font-weight: 800;
        display: grid;
        place-items: center;
    }

    .idle {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 4px 14px 4px 4px;
        font-size: 13.5px;
        color: var(--text-2);
        white-space: nowrap;
    }
    .idle strong {
        color: var(--text);
    }
    .idle :global(svg) {
        width: 16px;
        height: 16px;
        transition: transform 0.3s var(--ease-spring);
    }
    .idle:hover :global(svg) {
        transform: translateX(4px);
    }
    .idle-mark {
        display: grid;
        place-items: center;
        width: 40px;
        height: 40px;
        border-radius: 50%;
        background: conic-gradient(from 200deg, var(--accent), var(--art-2), var(--accent));
        color: #0b0913;
        font: italic 700 24px "Times New Roman", Georgia, serif;
        padding-bottom: 3px;
    }
    @media (max-width: 600px) {
        :global(:is([data-os="android"], [data-os="ios"])) .capsule {
            width: calc(100vw - 24px);
            padding: 6px;
            border-radius: 22px;
            background: rgb(12 10 18 / 0.96);
            box-shadow: 0 16px 40px -18px rgb(0 0 0 / 0.9), inset 0 1px 0 rgb(255 255 255 / 0.09);
        }
        :global(:is([data-os="android"], [data-os="ios"])) .tools { flex-wrap: wrap; justify-content: center; }
        :global(:is([data-os="android"], [data-os="ios"])) .vol { display: none; }
        :global(:is([data-os="android"], [data-os="ios"])) .radio-tools { justify-content: flex-start; }
        :global(:is([data-os="android"], [data-os="ios"])) .main > .icon-btn { width: 32px; flex-shrink: 0; }
        :global(:is([data-os="android"], [data-os="ios"])) .idle {
            width: 100%;
            min-width: 0;
            gap: 10px;
            padding-right: 10px;
            font-size: 12px;
        }
        :global(:is([data-os="android"], [data-os="ios"])) .idle > span:not(.idle-mark) {
            flex: 1;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        :global(:is([data-os="android"], [data-os="ios"])) .idle-mark,
        :global(:is([data-os="android"], [data-os="ios"])) .idle > :global(svg) {
            flex-shrink: 0;
        }
    }
    /* lite mode: a very light open/close instead of an instant snap. The width and
       corner radius ease over 180ms (one small fixed element), and the border
       brightens a touch under the pointer. */
    :global(:root.lite) .capsule {
        transition-property: width, border-radius, opacity, transform, background-color, border-color !important;
        transition-duration: 0.18s !important;
        transition-timing-function: ease-out !important;
    }
    :global(:root.lite) .capsule:hover {
        border-color: var(--text-4) !important;
    }
    :global(:root.lite) .capsule .play:active,
    :global(:root.lite) .capsule .icon-btn:active {
        transform: scale(0.92);
    }
</style>
