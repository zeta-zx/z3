/**
 * macOS AirPlay for the current song.
 *
 * AVRoutePickerView only routes audio that an AVPlayer is playing, and Zeta's
 * audible player is a Chromium <audio> element. This helper plays a second copy
 * of the same song through a small AVPlayer (electron/lib/airplay.swift) and
 * opens the system AirPlay picker against that player. Zeta's own <audio> keeps
 * playing on this Mac; the helper's copy stays muted until a receiver is picked,
 * and the renderer keeps it in sync with Zeta's clock.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { createServer, type Server, type RequestListener } from 'http';
import { Writable } from 'node:stream';
import { createInterface } from 'readline';
import { existsSync, readFileSync } from 'fs';
import { chmod, mkdir, rename, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

export interface AirPlayState {
    active: boolean;
    status: 'playing' | 'paused' | 'waiting';
    external: boolean;
    position: number;
    duration: number;
    volume: number;
    loaded: boolean;
    error?: string;
}

type AirPlayEvent =
    | { type: 'ready' }
    | { type: 'ended' }
    | { type: 'picker'; open: boolean }
    | ({ type: 'state' } & AirPlayState)
    | { type: 'error'; message: string };

const here = dirname(fileURLToPath(import.meta.url));

let child: ChildProcessWithoutNullStreams | null = null;
let starting: Promise<void> | null = null;
let stopped = false;

function helperPaths(): { binary: string; source: string | null } {
    // Packaged builds ship the Swift source as an extra resource (see the mac
    // build config in package.json). In dev the bundle runs from dist-electron,
    // so the source is in the repo's electron/lib folder.
    const candidates = [
        join(process.resourcesPath ?? '', 'airplay.swift'),
        join(here, 'airplay.swift'),
        join(here, '../electron/lib/airplay.swift'),
    ];
    const source = candidates.find((path) => existsSync(path)) ?? null;
    const prebuilt = join(process.resourcesPath ?? '', 'airplay-helper');
    if (existsSync(prebuilt)) return { binary: prebuilt, source };
    // Key the compiled helper on its source, so an app update with a changed
    // helper never runs an older binary left in the temp folder.
    const hash = source ? createHash('sha256').update(readFileSync(source)).digest('hex').slice(0, 16) : 'missing';
    return { binary: join(tmpdir(), `zeta-airplay-helper-${hash}`), source };
}

async function compile(binary: string, from: string): Promise<void> {
    await mkdir(dirname(binary), { recursive: true });
    // Compile to a temporary name and rename, so an interrupted build never
    // leaves a half-written binary that a later launch would try to run.
    const partial = `${binary}.${randomUUID()}.part`;
    try {
        await new Promise<void>((resolve, reject) => {
            const compiler = spawn('/usr/bin/swiftc', [
                '-O',
                '-parse-as-library',
                '-framework', 'AVFoundation',
                '-framework', 'AVKit',
                '-framework', 'AppKit',
                '-o', partial,
                from,
            ]);
            let errors = '';
            compiler.stderr.on('data', (chunk) => { errors += chunk.toString(); });
            compiler.on('error', (error) => reject(new Error(
                `AirPlay needs the Xcode command-line tools (swiftc). Install them with "xcode-select --install". (${error.message})`,
            )));
            compiler.on('close', (code) => {
                if (code === 0) resolve();
                else reject(new Error(errors.trim() || `swiftc exited ${code}`));
            });
        });
        await chmod(partial, 0o755);
        await rename(partial, binary);
    } finally {
        await rm(partial, { force: true }).catch(() => {});
    }
}

function listen(process: ChildProcessWithoutNullStreams) {
    const lines = createInterface({ input: process.stdout });
    lines.on('line', (line) => {
        let event: AirPlayEvent;
        try {
            event = JSON.parse(line) as AirPlayEvent;
        } catch {
            return;
        }
        if (event.type === 'state') {
            const { type: _type, ...state } = event;
            void _type;
            latest = state;
        } else if (event.type === 'error') {
            latest = { ...latest, error: event.message };
        }
        for (const listener of listeners) listener(event);
    });
    process.stderr.on('data', (chunk) => {
        const text = chunk.toString().trim();
        if (text) console.warn('[airplay]', text);
    });
    process.on('exit', () => {
        if (child === process) child = null;
    });
}

async function ensure(): Promise<ChildProcessWithoutNullStreams> {
    if (child && child.exitCode === null && !child.killed) return child;
    if (starting) {
        await starting;
        if (child) return child;
    }
    starting = (async () => {
        const { binary, source: from } = helperPaths();
        if (!existsSync(binary)) {
            if (!from) throw new Error('AirPlay helper source is missing.');
            await compile(binary, from);
        }
        const next = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'] });
        child = next;
        listen(next);
    })();
    try {
        await starting;
    } finally {
        starting = null;
    }
    if (!child) throw new Error('AirPlay helper did not start.');
    return child;
}

function send(message: Record<string, unknown>) {
    child?.stdin.write(`${JSON.stringify(message)}\n`);
}

let latest: AirPlayState = {
    active: false,
    status: 'paused',
    external: false,
    position: 0,
    duration: 0,
    volume: 1,
    loaded: false,
};
const listeners = new Set<(event: AirPlayEvent) => void>();

export function onAirPlay(listener: (event: AirPlayEvent) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/**
 * AVPlayer only opens a URL, and Zeta plays from bytes it already decoded.
 * Serve those bytes on localhost for as long as the song is being shared.
 */
let share: { server: Server; url: string } | null = null;

/** Stop serving the shared song, including keep-alive connections AVPlayer still holds. */
function closeShare() {
    share?.server.close();
    share?.server.closeAllConnections();
    share = null;
}

function serveShare(handler: RequestListener): Promise<string> {
    closeShare();
    // A random path keeps other local processes from guessing the URL.
    const path = `/${randomUUID()}`;
    return new Promise((resolve, reject) => {
        const server = createServer((request, response) => {
            if (request.url !== path) {
                response.writeHead(404).end();
                return;
            }
            if (request.method !== 'GET' && request.method !== 'HEAD') {
                response.writeHead(405).end();
                return;
            }
            handler(request, response);
        });
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            const port = address && typeof address === 'object' ? address.port : 0;
            share = { server, url: `http://127.0.0.1:${port}${path}` };
            resolve(share.url);
        });
    });
}

function shareAudio(bytes: Uint8Array, mimetype: string): Promise<string> {
    const body = Buffer.from(bytes);
    const type = mimetype || 'audio/mp4';
    return serveShare((request, response) => {
        const match = request.headers.range && /^bytes=(\d+)-(\d*)$/.exec(request.headers.range.trim());
        if (match) {
            const start = Number(match[1]);
            const end = Math.min(match[2] ? Number(match[2]) : body.length - 1, body.length - 1);
            if (!Number.isSafeInteger(start) || start >= body.length || end < start) {
                response.writeHead(416, { 'Content-Range': `bytes */${body.length}` }).end();
                return;
            }
            response.writeHead(206, {
                'Content-Type': type,
                'Content-Range': `bytes ${start}-${end}/${body.length}`,
                'Content-Length': end - start + 1,
                'Accept-Ranges': 'bytes',
            });
            response.end(body.subarray(start, end + 1));
            return;
        }
        response.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, 'Accept-Ranges': 'bytes' });
        response.end(body);
    });
}

// AVPlayer cannot open Electron protocol URLs. Resolve only existing audio
// grants and let the media handler stream the ranges the player requests.
export async function airplayShareStream(url: string, serve: (request: Request) => Promise<Response>) {
    if (!/^zeta-media:\/\/audio\/[0-9a-f-]{36}$/.test(url)) throw new Error('Invalid audio grant.');
    return serveShare(async (request, response) => {
        const controller = new AbortController();
        response.once('close', () => controller.abort());
        try {
            const result = await serve(new Request(url, {
                method: request.method,
                headers: request.headers.range ? { Range: request.headers.range } : {},
                signal: controller.signal,
            }));
            response.writeHead(result.status, Object.fromEntries(result.headers));
            if (result.body) await result.body.pipeTo(Writable.toWeb(response));
            else response.end();
        } catch {
            if (response.headersSent) response.destroy();
            else response.writeHead(502).end();
        }
    });
}

export async function airplayLoad(url: string, position: number, volume: number, paused: boolean): Promise<AirPlayState> {
    stopped = false;
    await ensure();
    send({ type: 'load', url, position, volume, paused });
    return latest;
}

export async function airplayTransport(action: 'play' | 'pause' | 'seek' | 'volume', value = 0): Promise<void> {
    if (stopped) return;
    await ensure();
    if (action === 'seek') send({ type: 'seek', seconds: value });
    else if (action === 'volume') send({ type: 'volume', volume: value });
    else send({ type: action });
}

export async function airplayShowPicker(anchor?: { x: number; y: number; width: number; height: number }): Promise<void> {
    await ensure();
    send({ type: 'showPicker', ...(anchor ?? {}) });
}

export async function airplayStop(): Promise<AirPlayState> {
    stopped = true;
    if (child) send({ type: 'stop' });
    closeShare();
    latest = { ...latest, active: false, external: false, status: 'paused' };
    return latest;
}

/** Share the bytes of the song that is already playing. Returns a local URL. */
export async function airplayShare(data: Uint8Array, mimetype: string): Promise<string> {
    if (!data?.byteLength) throw new Error('This song has no audio to share yet.');
    return shareAudio(data, mimetype);
}

export function airplayState(): AirPlayState {
    return latest;
}

export function shutdownAirPlay() {
    closeShare();
    if (!child) return;
    child.kill();
    child = null;
}

/** Renderer-facing controls. State changes are pushed on `zeta:airplay`. */
export const airplayRoutes = {
    airplayAvailable(): boolean {
        return process.platform === 'darwin';
    },
    airplayState,
    airplayLoad,
    airplayShare,
    airplayTransport,
    airplayShowPicker,
    airplayStop,
};
