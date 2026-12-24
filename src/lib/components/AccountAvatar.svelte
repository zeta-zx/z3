<script lang="ts">
    import Icon from './Icon.svelte';
    import { profileAvatarUrl } from '$lib/wayship-profile';

    let { avatar, name, size = 32 }: { avatar?: string; name?: string; size?: number } = $props();
    const src = $derived(name ? profileAvatarUrl(avatar) : '');
    const initial = $derived(name?.match(/[\p{L}\p{N}]/u)?.[0].toLocaleUpperCase());
    let failed = $state('');
</script>

<span class="avatar" style:--size={`${size}px`} aria-hidden="true">
    {#if src && src !== failed}
        {#key src}
            <img {src} alt="" referrerpolicy="no-referrer" onerror={(event) => {
                if (event.currentTarget instanceof HTMLImageElement) failed = event.currentTarget.src;
            }} />
        {/key}
    {:else if initial}
        {initial}
    {:else}
        <Icon name="user-round" />
    {/if}
</span>

<style>
    .avatar { display:grid; place-items:center; width:var(--size); height:var(--size); flex:none; overflow:hidden; border-radius:50%; background:var(--accent-soft); color:var(--accent); font-size:calc(var(--size) * .42); font-weight:660; line-height:1; }
    img { width:100%; height:100%; object-fit:cover; }
    .avatar :global(svg) { width:54%; height:54%; }
</style>
