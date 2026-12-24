<script lang="ts">
    import Icon from '$lib/components/Icon.svelte';
    import { stationStream, type Station } from '$lib/live-radio';
    import { playerState } from '$lib/state/player.svelte';
    import { stations } from '$lib/state/stations.svelte';
    import { toasts } from '$lib/state/toast.svelte';
    import { ui } from '$lib/state/ui.svelte';

    let url = $state('');
    let name = $state('');
    let adding = $state(false);
    let error = $state('');
    const current = $derived(stationStream(playerState.currentTrack?.id));

    async function add(event: SubmitEvent) {
        event.preventDefault();
        if (adding || !url.trim()) return;
        adding = true;
        error = '';
        try {
            const station = await stations.add(url, name);
            url = name = '';
            toasts.success(`Added ${station.name}`);
        } catch (reason) {
            // Electron prefixes errors that cross the process boundary.
            error = (reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '');
        } finally { adding = false; }
    }

    async function remove(station: Station) {
        if (await ui.confirm(`Remove “${station.name}”?`, { confirmLabel: 'Remove station' })) stations.remove(station);
    }
</script>

<svelte:head><title>Radio · Zeta</title></svelte:head>

<div class="page radio-page">
    <h1 class="page-title">Radio</h1>
    <p class="muted intro">Listen to any internet radio station. Paste its stream link, or try its website.</p>

    <form onsubmit={add}>
        <input class="input url" bind:value={url} oninput={() => error = ''} inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false"
            maxlength="2000" placeholder="https://station.example/stream.mp3" aria-label="Station URL" aria-invalid={!!error} />
        <input class="input name" bind:value={name} autocomplete="off" maxlength="80" placeholder="Name (optional)" aria-label="Station name" />
        <button class="btn btn-primary" disabled={adding || !url.trim()}><Icon name="plus" /> {adding ? 'Checking…' : 'Add station'}</button>
    </form>
    {#if error}<p class="error" role="alert">{error}</p>{/if}

    {#if stations.list.length}
        <ul>
            {#each stations.list as station (station.url)}
                {@const tuned = current === station.url && !playerState.paused}
                <li class:tuned>
                    <span class="receiver" aria-hidden="true"><Icon name="radio" /></span>
                    <span class="copy">
                        <strong class="ellipsis">{station.name}</strong>
                        <small class="ellipsis muted">{tuned ? playerState.isLoading ? 'Tuning in…' : 'Playing live' : station.url}</small>
                    </span>
                    <button class="btn" onclick={() => stations.toggle(station)} aria-label={`${tuned ? 'Stop' : 'Play'} ${station.name}`}>
                        <Icon name={tuned ? 'square' : 'play'} /> {tuned ? 'Stop' : 'Play'}
                    </button>
                    <button class="icon-btn" onclick={() => remove(station)} title="Remove station" aria-label={`Remove ${station.name}`}><Icon name="trash-2" /></button>
                </li>
            {/each}
        </ul>
    {:else}
        <div class="none">
            <span class="receiver"><Icon name="radio" /></span>
            <strong>No stations yet</strong>
            <p class="muted">Stations you add stay on this device.</p>
        </div>
    {/if}
</div>

<style>
    .radio-page { max-width: 850px; }
    .intro { margin: 10px 0 0; }
    form { display: flex; flex-wrap: wrap; gap: 8px; margin: 18px 0 10px; }
    .url { flex: 3 1 260px; min-width: 0; }
    .name { flex: 1 1 150px; min-width: 0; }
    .error { margin: 0 0 10px; color: var(--danger, #ff8c8c); font-size: 13px; }
    .none { display: grid; justify-items: center; gap: 6px; padding: 56px 16px; text-align: center; }
    .none .receiver { width: 56px; margin-bottom: 6px; border-radius: 16px; }
    .none p { margin: 0; }
    ul { list-style: none; margin: 14px 0 0; padding: 0; display: grid; gap: 8px; }
    li { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 13px; background: var(--bg-raised); }
    .receiver { display: grid; place-items: center; flex: none; width: 40px; aspect-ratio: 1; border-radius: 11px; color: var(--text-2); background: rgb(255 255 255 / .06); }
    .receiver :global(svg) { width: 20px; height: 20px; }
    .tuned .receiver { color: var(--accent); }
    .copy { flex: 1; min-width: 0; display: grid; gap: 2px; }
</style>
