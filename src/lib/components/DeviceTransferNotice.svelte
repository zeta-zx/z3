<script lang="ts">
    import { deviceTransfers } from '$lib/state/device-transfer.svelte';
    import Icon from './Icon.svelte';
    const incoming = $derived(deviceTransfers.incoming);
    const outgoing = $derived(deviceTransfers.outgoing);
</script>

{#if incoming}
    <aside class="transfer" aria-label="Incoming Wayship transfer" aria-live="polite">
        <Icon name={incoming.track ? "headphones" : "list-music"} />
        <div>
            <small>{incoming.link.deviceName || "Wayship device"}</small>
            <strong>{incoming.track ? `Continue “${incoming.track.title}” here?` : `Add ${incoming.queue.length} songs to your queue?`}</strong>
            {#if incoming.track}<p>{incoming.queue.length ? `Replace your queue with ${incoming.queue.length} upcoming songs from ${incoming.link.deviceName || 'this device'}.` : 'This song arrives with an empty queue.'}</p>{/if}
            {#if incoming.skipped}<p>{incoming.skipped} local tracks are unavailable here.</p>{/if}
            {#if incoming.phase === 'offer'}
                <div class="actions">
                    <button class="btn btn-primary" onclick={() => deviceTransfers.accept()}>{incoming.track ? "Continue here" : "Add to queue"}</button>
                    <button class="btn" onclick={() => deviceTransfers.decline()}>Decline</button>
                </div>
            {:else}<p>{incoming.phase === 'loading' ? 'Loading the song…' : 'Finishing transfer…'}</p>{/if}
        </div>
    </aside>
{:else if outgoing}
    <aside class="transfer" role="status">
        <Icon name="send" />
        <span>{outgoing.committed ? 'Finishing transfer' : 'Waiting for acceptance'} · {outgoing.link.deviceName || 'Wayship device'}</span>
    </aside>
{/if}

<style>
    .transfer { position:fixed; z-index:1350; inset:calc(var(--titlebar-h) + 10px) 14px auto auto; display:flex; align-items:flex-start; gap:12px; max-width:min(350px,calc(100vw - 28px)); padding:13px 16px; border:1px solid var(--border-strong); border-radius:14px; color:var(--text); background:var(--bg-raised); box-shadow:0 6px 24px #0005; font-size:13px; }
    .transfer :global(svg) { width:18px; height:18px; flex:none; color:var(--accent); }
    .transfer small,.transfer strong { display:block; }
    .transfer small,.transfer p { color:var(--text-2); margin:0 0 4px; }
    .transfer p { margin:5px 0; }
    .actions { display:flex; gap:6px; margin-top:9px; }
</style>
