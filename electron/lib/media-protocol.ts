import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { net } from 'electron';
import { AUDIO_OPENING_BYTES, mediaByteRange, trustedAudioUrl } from './media-url';

type Source = { kind: 'local'; path: string } | { kind: 'remote'; url: string; size: number; opening?: Uint8Array }
    | { kind: 'radio'; url: string };
const grants = new Map<string, { source: Source; mimetype: string; until: number }>();

function register(source: Source, mimetype: string) {
    const key = randomUUID();
    grants.set(key, { source, mimetype, until: Date.now() + 45 * 60_000 });
    if (grants.size > 24) grants.delete(grants.keys().next().value!);
    return `zeta-media://audio/${key}`;
}

export function registerLocalAudio(path: string, mimetype: string) {
    return register({ kind: 'local', path }, mimetype);
}

export function registerAudioStream(input: string, mimetype: string, size?: number, opening?: Uint8Array) {
    const url = trustedAudioUrl(input, mimetype);
    if (!url || !size || !Number.isSafeInteger(size) || size < 1) return undefined;
    return register({ kind: 'remote', url: url.href, size, opening }, mimetype);
}

// One station plays at a time. Electron doesn't reliably cancel a response when
// its media element goes away, so the player closes the connection itself.
let radio = new AbortController();

export function stopRadioStream() {
    radio.abort();
}

export function registerRadioStream(url: string) {
    stopRadioStream();
    radio = new AbortController();
    return register({ kind: 'radio', url }, 'audio/mpeg');
}

// Live streams have no length or ranges, so pass the station through as it arrives.
async function serveRadio(url: string): Promise<Response> {
    const { signal } = radio;
    if (signal.aborted) return new Response(null, { status: 404 });
    const station = await net.fetch(url, { credentials: 'omit', cache: 'no-store', signal }).catch(() => null);
    if (!station?.ok || !station.body) {
        stopRadioStream();
        return new Response(null, { status: 502 });
    }
    return new Response(station.body, { headers: {
        'Content-Type': station.headers.get('content-type') || 'audio/mpeg',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Content-Security-Policy': "default-src 'none'",
        'X-Content-Type-Options': 'nosniff',
    } });
}

export async function serveAudioStream(request: Request): Promise<Response> {
    const { protocol, hostname, pathname } = new URL(request.url);
    if (protocol !== 'zeta-media:' || hostname !== 'audio' || !/^\/[0-9a-f-]{36}$/.test(pathname)) {
        return new Response(null, { status: 404 });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    const grant = grants.get(pathname.slice(1));
    if (!grant || grant.until < Date.now()) return new Response(null, { status: 404 });
    const source = grant.source;
    if (source.kind === 'radio') return serveRadio(source.url);
    const file = source.kind === 'local' ? await open(source.path, 'r').catch(() => null) : null;
    const size = source.kind === 'remote' ? source.size : (await file?.stat().catch(() => null))?.size;
    if (!size) {
        await file?.close();
        return new Response(null, { status: 404 });
    }
    const rangeHeader = request.headers.get('range');
    const range = mediaByteRange(rangeHeader, size);
    if (!range) {
        await file?.close();
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    const headers = new Headers({
        'Content-Type': grant.mimetype,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(range.end - range.start + 1),
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Content-Security-Policy': "default-src 'none'",
        'X-Content-Type-Options': 'nosniff',
    });
    if (rangeHeader) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
    const response = { status: rangeHeader ? 206 : 200, headers };
    if (request.method === 'HEAD') {
        await file?.close();
        return new Response(null, response);
    }
    if (source.kind === 'local') {
        const stream = file!.createReadStream({ start: range.start, end: range.end, signal: request.signal });
        const body = Readable.toWeb(stream, {
            strategy: { highWaterMark: 128 * 1024, size: (chunk: Buffer) => chunk.byteLength },
        });
        return new Response(body as ReadableStream<Uint8Array>, response);
    }

    // The media element asks for an open-ended range. Read bounded ranges
    // upstream and stop fetching as soon as the element seeks or changes song.
    let cursor = range.start;
    const controller = new AbortController();
    const signal = AbortSignal.any([request.signal, controller.signal]);
    return new Response(new ReadableStream<Uint8Array>({
        async pull(output) {
            if (source.opening && cursor < source.opening.length) {
                const next = Math.min(range.end + 1, source.opening.length);
                output.enqueue(source.opening.subarray(cursor, next));
                cursor = next;
                if (cursor > range.end) output.close();
                return;
            }
            const length = cursor === range.start ? AUDIO_OPENING_BYTES : 512 * 1024;
            const end = Math.min(cursor + length - 1, range.end);
            const media = await net.fetch(source.url, {
                redirect: 'error', credentials: 'omit',
                signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
                headers: { Range: `bytes=${cursor}-${end}` },
            });
            const expected = `bytes ${cursor}-${end}/${size}`;
            if (media.status !== 206 || media.headers.get('content-range') !== expected) {
                await media.body?.cancel();
                throw new Error('The audio source could not serve the requested range.');
            }
            const bytes = new Uint8Array(await media.arrayBuffer());
            if (bytes.length !== end - cursor + 1) throw new Error('The audio source returned an incomplete range.');
            output.enqueue(bytes);
            cursor = end + 1;
            if (cursor > range.end) output.close();
        },
        cancel() { controller.abort(); },
    }), response);
}
