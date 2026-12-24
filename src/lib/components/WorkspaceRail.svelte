<script lang="ts">
    import { page } from '$app/state';
    import { createPlaylistWith } from '$lib/actions';
    import { libraryState, FAVOURITES_ID } from '$lib/state/library.svelte';
    import { wayship } from '$lib/state/wayship.svelte';
    import AccountAvatar from './AccountAvatar.svelte';
    import Cover from './Cover.svelte';
    import Icon from './Icon.svelte';

    const nav = [
        ['/music', 'house', 'Home'],
        ['/music/library/songs', 'music-2', 'Songs'],
        ['/music/library/albums', 'disc-3', 'Albums'],
        ['/music/library/artists', 'mic-vocal', 'Artists'],
        ['/music/library/downloads', 'download', 'Downloads'],
        ['/music/radio', 'radio', 'Radio'],
        ['/music/stats', 'chart-no-axes-column', 'Listening stats'],
    ];
    const path = $derived(page.url.pathname);
    const playlists = $derived(libraryState.playlists.filter(p => p.id !== 'downloads').slice(0, 24));
    const signedIn = $derived(wayship.connected && !wayship.authorizationRejected);
    const accountName = $derived(signedIn ? wayship.displayName || wayship.handle || 'Wayship' : '');
</script>

<aside class="rail" aria-label="Music workspace">
    <nav aria-label="Music navigation">
        {#each nav as [href, icon, label]}
            <a class="row" href={href} aria-current={path === href ? 'page' : undefined}>
                <Icon name={icon} /><span class="ellipsis">{label}</span>
            </a>
        {/each}
    </nav>

    <div class="playlists">
        <div class="label playlist-head">
            <a href="/music/library" aria-current={path === '/music/library' ? 'page' : undefined}>Playlists</a>
            <button class="icon-btn sm" type="button" onclick={() => createPlaylistWith()} aria-label="New playlist" title="New playlist"><Icon name="plus" /></button>
        </div>
        <nav class="playlist-scroll" aria-label="Playlists">
            {#each playlists as list (list.id)}
                {@const href = '/music/playlist/' + encodeURIComponent(list.id)}
                <a class="row" href={href} aria-current={path === href ? 'page' : undefined} title={list.name}>
                    {#if list.id === FAVOURITES_ID}<Icon name="heart" />
                    {:else if list.thumbnail}<Cover src={list.thumbnail} title={list.name} size={18} radius="4px" />
                    {:else}<Icon name="list-music" />{/if}
                    <span class="ellipsis">{list.name}</span>
                </a>
            {/each}
            {#if libraryState.playlists.length > playlists.length}
                <a class="row" href="/music/library"><Icon name="library-big" /><span>All playlists</span></a>
            {/if}
        </nav>
    </div>

    <nav class="tail" aria-label="App navigation">
        <a class="row" href="/music/settings" aria-current={path === '/music/settings' ? 'page' : undefined}><Icon name="settings-2" /><span>Settings</span></a>
        <a class="row account" href="/music/account" aria-current={path === '/music/account' ? 'page' : undefined} title="Account & devices">
            <AccountAvatar avatar={wayship.avatarUrl} name={accountName} />
            <span class="ellipsis">{accountName || (wayship.authorizationRejected ? 'Reconnect Wayship' : 'Sign in')}</span>
            <Icon name="chevron-right" />
        </a>
    </nav>
</aside>

<style>
    .rail { min-block-size:0; min-inline-size:0; display:flex; flex-direction:column; gap:16px; padding:9px 8px 8px; border-radius:12px; border:1px solid var(--border); background:rgb(255 255 255 / .028); }
    nav { display:grid; align-content:start; gap:2px; }
    .label { color:var(--text-2); margin:0 8px 4px; font-size:12px; font-weight:600; }
    .playlist-head { display:flex; align-items:center; justify-content:space-between; margin-right:1px; }
    .playlist-head a:hover { color:var(--text); }
    .playlist-head .icon-btn { width:23px; height:23px; }
    .playlists { display:flex; flex:1; min-block-size:0; flex-direction:column; }
    .playlist-scroll { overflow:auto; scrollbar-width:thin; }
    .row { display:flex; align-items:center; gap:9px; min-width:0; min-height:33px; padding:4px 9px; border-radius:7px; font-size:13px; font-weight:540; color:var(--text-2); }
    .row > :global(svg) { width:16px; height:16px; flex:none; }
    .row:hover { background:rgb(255 255 255 / .055); color:var(--text); }
    .row[aria-current="page"] { background:rgb(255 255 255 / .085); color:var(--text); }
    .row[aria-current="page"] > :global(svg) { color:var(--accent); }
    .tail { border-top:1px solid var(--border); padding-top:8px; }
    .account { min-height:42px; margin-top:3px; padding-inline:6px; }
    .account > span.ellipsis { flex:1; min-width:0; }
    .account > :global(svg) { width:13px; color:var(--text-3); }
</style>
