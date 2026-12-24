<script lang="ts">
    import type { LiquidGlass } from '@ybouane/liquidglass';
    import { artworkState } from '$lib/state/artwork.svelte';

    let { enabled, radius = 23 }: { enabled: boolean; radius?: number } = $props();
    let root = $state<HTMLDivElement>();
    let source = $state<HTMLCanvasElement>();
    let pane = $state<HTMLDivElement>();
    let instance: LiquidGlass | undefined;
    let refracting = $state(false);

    // Keep the shader's sample root separate from the controls, track list and
    // changing playback clock. It only sees this small, origin-clean canvas.
    $effect(() => {
        const canvas = source;
        const colors = artworkState.palette.colors;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx || !enabled) return;
        ctx.fillStyle = '#1a1722';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        const spots = [[60, 96, 182], [480, 4, 160], [320, 106, 138]];
        colors.forEach((color, index) => {
            const [x, y, radius] = spots[index];
            const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
            gradient.addColorStop(0, `rgba(${color.join(',')}, ${index === 0 ? 0.32 : 0.18})`);
            gradient.addColorStop(1, `rgba(${color.join(',')}, 0)`);
            ctx.fillStyle = gradient;
            ctx.fillRect(0, 0, canvas.width, canvas.height);
        });
        instance?.markChanged(canvas);
    });

    $effect(() => {
        const host = root, target = pane, cornerRadius = radius;
        if (!enabled || !host || !target) return;
        const preference = matchMedia('(prefers-reduced-transparency: reduce)');
        let active = true;
        let revision = 0;
        let starting = false;
        const stop = () => { revision++; instance?.destroy(); instance = undefined; refracting = false; };
        const sync = async () => {
            if (preference.matches) { stop(); return; }
            if (document.hidden || instance || starting) return;
            const run = revision;
            starting = true;
            try {
                const { LiquidGlass } = await import('@ybouane/liquidglass');
                if (!active || run !== revision) return;
                const next = await LiquidGlass.init({
                    root: host, glassElements: [target],
                    defaults: {
                        cornerRadius, zRadius: Math.min(22, cornerRadius), refraction: 0.68, chromAberration: 0.045,
                        edgeHighlight: 0.24, specular: 0.12, blurAmount: 0.10, shadowOpacity: 0.16,
                    },
                });
                if (!active || run !== revision) { next.destroy(); return; }
                instance = next;
                refracting = true;
            } catch { /* The static material remains if WebGL is unavailable. */ }
            finally {
                starting = false;
                if (active && run !== revision && !preference.matches) void sync();
            }
        };
        // Hidden windows stop receiving animation frames naturally. Only the
        // accessibility preference requires tearing down an active instance.
        const onShow = () => { if (!document.hidden && !instance) void sync(); };
        preference.addEventListener('change', sync);
        document.addEventListener('visibilitychange', onShow);
        void sync();
        return () => {
            active = false;
            stop();
            preference.removeEventListener('change', sync);
            document.removeEventListener('visibilitychange', onShow);
        };
    });
</script>

<div class="material" class:refracting bind:this={root} aria-hidden="true">
    <canvas class="source" bind:this={source} width="560" height="112"></canvas>
    <div class="pane" bind:this={pane}></div>
</div>

<style>
    .material, .source, .pane { position:absolute; inset:0; width:100%; height:100%; border-radius:inherit; pointer-events:none; }
    /* LiquidGlass adds a padded canvas for its shadow. Keep that extra
       area from expanding the window at widths with a full-width player. */
    .material { z-index:0; opacity:0; overflow:clip; }
    .material.refracting { opacity:1; }
</style>
