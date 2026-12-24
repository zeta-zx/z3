<script lang="ts">
    import DeviceTransferNotice from "$lib/components/DeviceTransferNotice.svelte";
    import PlayerEngine from "$lib/components/PlayerEngine.svelte";
    import AmbientBackground from "$lib/components/AmbientBackground.svelte";
    import Dock from "$lib/components/Dock.svelte";
    import PlayerCapsule from "$lib/components/PlayerCapsule.svelte";
    import NowPlaying from "$lib/components/NowPlaying.svelte";
    import TitleBar from "$lib/components/TitleBar.svelte";
    import SidePanel from "$lib/components/SidePanel.svelte";
    import WorkspaceRail from "$lib/components/WorkspaceRail.svelte";
    import ContextMenu from "$lib/components/ContextMenu.svelte";
    import Dialog from "$lib/components/Dialog.svelte";
    import Shortcuts from "$lib/components/Shortcuts.svelte";
    import { ui } from "$lib/state/ui.svelte";
    import { page } from "$app/state";
    import { afterNavigate } from "$app/navigation";
    import { fly } from "svelte/transition";
    import { onMount } from "svelte";
    import { prefersReducedMotion } from "svelte/motion";
    import { settingsState } from "$lib/state/settings.svelte";
    import { isMobile } from '$lib/platform';

    let { children } = $props();

    let main = $state<HTMLElement>();
    onMount(() => settingsState.startSnapshots());

    // Pause decorative animations while the window isn't visible.
    onMount(() => {
        const root = document.documentElement;
        const sync = () => root.setAttribute("data-idle", String(document.hidden));
        sync();
        document.addEventListener("visibilitychange", sync);
        return () => {
            document.removeEventListener("visibilitychange", sync);
            root.removeAttribute("data-idle");
        };
    });

    // Each page starts at the top.
    afterNavigate(() => {
        main?.scrollTo({ top: 0 });
        if (isMobile && ui.sidePanel) { ui.sidePanel = null; ui.save(); }
    });
</script>

<AmbientBackground
    intensity={ui.nowPlayingOpen ? 1 : 0}
    hidden={ui.nowPlayingOpen && ui.nowPlayingMode !== "lyrics" && ui.nowPlayingMode !== "stage"}
/>

{#if !isMobile}
    <TitleBar hidden={ui.nowPlayingOpen}>
        {#snippet toolbar()}<Dock inset />{/snippet}
    </TitleBar>
{/if}

<div class="world" class:desktop={!isMobile} class:behind={ui.nowPlayingOpen} class:panel-open={!!ui.sidePanel}>
    {#if !isMobile}<WorkspaceRail />{/if}
    <div class="bench">
        {#if isMobile}<Dock />{/if}
        <main bind:this={main}>
            {#key page.url.pathname}
                <div class="route" in:fly={{ y: isMobile ? 12 : 9, duration: ui.lite || prefersReducedMotion.current ? 0 : 235, opacity: 0.45 }}>
                    {@render children()}
                </div>
            {/key}
        </main>
        <PlayerCapsule docked={!isMobile} />
    </div>

    {#if ui.sidePanel}
        <SidePanel embedded={!isMobile} />
    {/if}
</div>

{#if ui.nowPlayingOpen}
    <NowPlaying />
{/if}

<DeviceTransferNotice />
<PlayerEngine />
<ContextMenu />
<Dialog />
<Shortcuts />

<style>
    .world {
        position: relative;
        z-index: 1;
        height: 100dvh;
        transition: opacity 0.5s var(--ease-out), scale 0.6s var(--ease-out), visibility 0s;
    }
    .bench { height:100%; min-height:0; min-width:0; }
    .world.desktop {
        display:grid;
        grid-template-columns:var(--rail-width) minmax(0,1fr);
        grid-template-areas:"rail work";
        --rail-width:clamp(148px,16vw,202px);
        gap:10px;
        padding:calc(var(--workspace-bar-h) + 8px) 10px 10px;
        background:rgb(12 11 15 / .86);
    }
    .desktop .bench { grid-area:work; display:grid; grid-template-rows:minmax(0,1fr) auto; }
    .desktop main { min-height:0; padding:10px 0 14px; scroll-padding-top:16px; }
    .desktop :global(.page) { padding-inline:clamp(15px,2vw,30px); }
    .desktop :global(.page-title) { font-size:clamp(34px,4vw,56px); }
    /* The panel stays docked down to the desktop minimum, narrowing the rail and queue at that end. */
    @media (min-width:880px) {
        .desktop.panel-open {
            --rail-width:clamp(156px,13vw,202px);
            grid-template-columns:var(--rail-width) minmax(0,1fr) clamp(240px,26vw,370px);
            grid-template-areas:"rail work inspector";
        }
    }
    @media (max-width:1120px) {
        .desktop.panel-open :global(.page-title) { font-size:clamp(30px, 3.4vw, 44px); }
    }
    /* Recede while the full-screen player is up, then stop painting entirely. */
    .world.behind {
        opacity: 0;
        scale: 0.96;
        pointer-events: none;
        visibility: hidden;
        transition: opacity 0.5s var(--ease-out), scale 0.6s var(--ease-out), visibility 0s 0.6s;
    }
    main {
        height: 100%;
        overflow-y: auto;
        overflow-x: hidden;
        /* room for the floating dock and player capsule */
        padding: calc(var(--titlebar-h) + 74px) 0 120px;
        scroll-padding-top: calc(var(--titlebar-h) + 74px);
        transition: padding-right 0.45s var(--ease-out);
    }
    /* Leave room for the floating panel on wide touch layouts. */
    @media (min-width: 1180px) {
        .world:not(.desktop).panel-open main {
            padding-right: calc(var(--panel-w) + 24px);
        }
    }
    .route {
        min-height: 100%;
    }
    @media (max-width: 600px) {
        :global(:is([data-os="android"], [data-os="ios"])) .world:has(:global(.search)) main {
            padding-top: calc(var(--titlebar-h) + 146px);
        }
        :global(:is([data-os="android"], [data-os="ios"])) :global(.page) {
            padding: 8px 18px 40px;
        }
    }
</style>
