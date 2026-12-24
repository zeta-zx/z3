import { TRANSFER_LIMIT, resolveReference, trackReference, type TransferKind } from '$lib/playback-transfer';
import { isLiveRadio } from '$lib/live-radio';
import type { Song } from '$lib/schema';
import { libraryState } from './library.svelte';
import { playerState, continuePlayback, getUpcomingTracks, loadTrack } from './player.svelte';
import { toasts } from './toast.svelte';

type Link = { id: string; deviceName?: string; channel?: RTCDataChannel };
type Request = { id: string; kind: TransferKind; link: Link; timer: ReturnType<typeof setTimeout> };
type Incoming = Request & { track: Song | null; queue: Song[]; skipped: number; phase: 'offer' | 'loading' | 'ready' | 'applying' };
type Outgoing = Request & { trackId?: string; committed: boolean };

function send(link: Link, message: object) {
    if (link.channel?.readyState !== 'open') throw new Error('The device disconnected.');
    const payload = JSON.stringify({ type: 'device-transfer', ...message });
    if (payload.length > 32_000) throw new Error('This queue is too large to send.');
    link.channel.send(payload);
}

class DeviceTransfers {
    incoming = $state.raw<Incoming | null>(null);
    outgoing = $state.raw<Outgoing | null>(null);

    private resetIncoming() {
        if (this.incoming) clearTimeout(this.incoming.timer);
        this.incoming = null;
    }

    private resetOutgoing() {
        if (this.outgoing) clearTimeout(this.outgoing.timer);
        this.outgoing = null;
    }

    disconnect(linkId: string) {
        if (this.incoming?.link.id === linkId) this.resetIncoming();
        if (this.outgoing?.link.id === linkId) {
            this.resetOutgoing();
            toasts.info('The device disconnected before confirming the transfer.');
        }
    }

    offer(link: Link, kind: TransferKind) {
        if (this.incoming || this.outgoing) throw new Error('Finish the current device transfer first.');
        const track = playerState.currentTrack;
        if (kind === 'playback' && (!track || isLiveRadio(track.id))) throw new Error('Play a song to move it to another device.');
        // Keep manual repeats, then fill remaining slots from the listening context.
        const manual = playerState.upNext.slice(0, TRANSFER_LIMIT);
        const ids = new Set(manual.map(song => song.id));
        const queue = [...manual, ...getUpcomingTracks(TRANSFER_LIMIT).filter(song => !ids.has(song.id))].slice(0, TRANSFER_LIMIT);
        if (kind === 'queue' && !queue.length) throw new Error('There are no upcoming songs to send.');
        const id = crypto.randomUUID();
        send(link, { step: 'offer', id, kind, track: kind === 'playback' && track ? trackReference(track) : null, queue: queue.map(trackReference) });
        this.outgoing = { id, link, kind, trackId: track?.id, committed: false, timer: setTimeout(() => {
            this.resetOutgoing();
            if (link.channel?.readyState === 'open') send(link, { step: 'cancel', id });
            toasts.info('The other device did not confirm the transfer.');
        }, 90_000) };
    }

    decline() {
        const request = this.incoming;
        this.resetIncoming();
        if (request?.link.channel?.readyState === 'open') send(request.link, { step: 'cancel', id: request.id });
    }

    async accept() {
        const request = this.incoming;
        if (!request || request.phase !== 'offer') return;
        this.incoming = { ...request, phase: 'loading' };
        try {
            if (request.track) await loadTrack(request.track);
            if (this.incoming?.id !== request.id) return;
            send(request.link, { step: 'ready', id: request.id });
            this.incoming = { ...request, phase: 'ready' };
        } catch {
            if (this.incoming?.id !== request.id) return;
            this.decline();
            toasts.error('This device could not load the song.');
        }
    }

    async receive(link: Link, msg: Record<string, unknown>) {
        const { id, step, kind } = msg;
        if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) return;
        const outgoing = this.outgoing;
        const incoming = this.incoming;
        const fromSender = incoming?.id === id && incoming.link.id === link.id;
        const fromReceiver = outgoing?.id === id && outgoing.link.id === link.id;
        if (step === 'offer') {
            if (fromSender) return;
            if (!Array.isArray(msg.queue) || msg.queue.length > TRANSFER_LIMIT || (kind !== 'playback' && kind !== 'queue')) return;
            const resolve = (value: unknown) => resolveReference(value, song => libraryState.findLocalTrack(song));
            const track = kind === 'playback' ? resolve(msg.track) : null;
            const queue = msg.queue.map(resolve).filter((song): song is Song => !!song);
            if (incoming || outgoing || (kind === 'playback' ? !track : !queue.length)) {
                send(link, { step: 'cancel', id });
                return;
            }
            this.incoming = { id, kind, link, track, queue, skipped: msg.queue.length - queue.length, phase: 'offer',
                timer: setTimeout(() => this.decline(), 90_000) };
        } else if (step === 'cancel') {
            if (fromSender) this.resetIncoming();
            if (fromReceiver) { this.resetOutgoing(); toasts.info('The transfer was cancelled or unavailable on the other device.'); }
        } else if (step === 'ready' && fromReceiver && !outgoing.committed) {
            if (outgoing.kind === 'playback' && playerState.currentTrack?.id !== outgoing.trackId) {
                this.resetOutgoing();
                send(link, { step: 'cancel', id });
                return;
            }
            this.outgoing = { ...outgoing, committed: true };
            send(link, { step: 'commit', id, position: playerState.currentTime, paused: playerState.paused });
        } else if (step === 'commit' && fromSender && incoming.phase === 'ready') {
            if (typeof msg.position !== 'number' || !Number.isFinite(msg.position) || typeof msg.paused !== 'boolean') return;
            this.incoming = { ...incoming, phase: 'applying' };
            let applied = true;
            if (incoming.track) {
                const position = Math.max(0, Math.min(msg.position, incoming.track.duration || 86400));
                applied = await continuePlayback(incoming.track, incoming.queue, position, msg.paused);
            } else playerState.upNext = [...playerState.upNext, ...incoming.queue];
            if (this.incoming?.id !== id) return;
            this.resetIncoming();
            send(link, { step: applied ? 'applied' : 'cancel', id });
            if (applied) toasts.success(incoming.track ? 'Playback moved here.' : `Added ${incoming.queue.length} upcoming songs.`);
        } else if (step === 'applied' && fromReceiver && outgoing.committed) {
            this.resetOutgoing();
            if (outgoing.kind === 'playback' && playerState.currentTrack?.id === outgoing.trackId) playerState.paused = true;
            toasts.success(outgoing.kind === 'playback' ? `Playback moved to ${link.deviceName}.` : `Queue sent to ${link.deviceName}.`);
        }
    }
}

export const deviceTransfers = new DeviceTransfers();
