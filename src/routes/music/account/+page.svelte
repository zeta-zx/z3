<script lang="ts">
    import Icon from '$lib/components/Icon.svelte';
    import AccountAvatar from '$lib/components/AccountAvatar.svelte';
    import PeerSettings from '$lib/components/PeerSettings.svelte';
    import { wayship } from '$lib/state/wayship.svelte';

    let includeAudio = $state(false);
    const signedIn = $derived(wayship.connected && !wayship.authorizationRejected && !!wayship.accountId);
    const accountName = $derived(signedIn ? wayship.displayName || wayship.handle || 'Wayship' : '');
</script>

<div class="page account-page">
    <h1 class="page-title">Account &amp; devices</h1>
    <section class="identity">
        <AccountAvatar avatar={wayship.avatarUrl} name={accountName} size={46} />
        <div>
            <strong>{accountName || 'Wayship sign-in'}</strong>
            <span class="muted">{signedIn ? `@${wayship.handle} · Wayship` : 'Sign-in is optional. Play, download and manage music offline.'}</span>
        </div>
    </section>
    <div class="storage-note">
        <Icon name="hard-drive" />
        <p>Wayship provides your login and helps devices find each other. Your library stays on your devices. To restore it when your other device isn’t online, use a Zeta backup.</p>
        <a href="/music/settings" class="btn">Backup settings</a>
    </div>
    <label class="transfer-pref"><input type="checkbox" bind:checked={includeAudio} /> Include downloaded audio in device backups</label>
    <PeerSettings {includeAudio} />
</div>

<style>
    .account-page { max-width:850px; padding-top:14px; }
    .page-title { margin:9px 0 18px; }
    .identity { display:flex; align-items:center; gap:13px; border:1px solid var(--border); border-radius:12px; padding:14px; background:var(--bg-raised); }
    .identity div { display:grid; gap:4px; }
    .identity strong { font-size:17px; }
    .storage-note { margin:12px 0; display:flex; align-items:center; flex-wrap:wrap; gap:10px; min-width:0; padding:11px 14px; border:1px solid var(--border); border-radius:13px; color:var(--text-2); font-size:13px; line-height:1.45; }
    .storage-note :global(svg) { width:18px; height:18px; color:var(--accent); flex:none; }
    .storage-note p { min-width:min(100%,220px); flex:1; margin:0; }
    .storage-note .btn { min-height:32px; font-size:12px; }
    .transfer-pref { margin-bottom:13px; display:flex; gap:8px; align-items:center; color:var(--text-2); font-size:13px; }
</style>
