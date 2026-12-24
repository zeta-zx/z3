<script lang="ts">
    import { onMount } from "svelte";
    import { youtubeHttp, type MusicNetworkSettings } from "$lib/android/youtube-http";
    import { mobileYoutube } from "$lib/android/youtube-network";
    import { toasts } from "$lib/state/toast.svelte";

    let settings = $state<MusicNetworkSettings>();
    let busy = $state(false);

    onMount(() => {
        void youtubeHttp.status().then(value => settings = value).catch(error => toasts.error(error));
    });

    async function toggle(key: keyof MusicNetworkSettings) {
        if (!settings || busy) return;
        busy = true;
        try {
            settings = await youtubeHttp.configure({ ...settings, [key]: !settings[key] });
            mobileYoutube.reset();
        } catch (error) { toasts.error(error); }
        finally { busy = false; }
    }
</script>

<div class="option">
    <div>
        <strong>Wi-Fi recovery</strong>
        <p>If Wi-Fi can’t find a YouTube server, retry its address through Cloudflare’s encrypted DNS. Music still comes directly from YouTube.</p>
    </div>
    <button class="switch" role="switch" aria-label="Wi-Fi recovery" aria-checked={settings?.recover ?? false}
        disabled={busy || !settings} onclick={() => toggle("recover")}></button>
</div>
<div class="option">
    <div>
        <strong>Wi-Fi only for YouTube audio</strong>
        <p>Wait for Wi-Fi before searching YouTube or streaming and downloading audio. Saved songs still work offline.</p>
    </div>
    <button class="switch" role="switch" aria-label="Wi-Fi only for YouTube audio" aria-checked={settings?.wifiOnly ?? false}
        disabled={busy || !settings} onclick={() => toggle("wifiOnly")}></button>
</div>

<style>
    .option { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 14px 20px; border-bottom: 1px solid var(--border); }
    strong { font-weight: 650; }
    p { color: var(--text-3); font-size: 13px; margin-top: 2px; }
</style>
