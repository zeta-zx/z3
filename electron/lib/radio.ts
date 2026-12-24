import { net } from 'electron';
import { isStationPlaylist, mediaType, parseStationUrl, resolveStation, type StationResponse } from '../../src/lib/live-radio';
import { registerRadioStream, stopRadioStream } from './media-protocol';

const MAX_PLAYLIST_BYTES = 64 * 1024;

async function readPlaylist(response: Response): Promise<string> {
    const reader = response.body!.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size < MAX_PLAYLIST_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.length;
    }
    return Buffer.concat(chunks).toString('utf8');
}

async function probe(url: string): Promise<StationResponse> {
    // A live stream never ends. Abort once its headers are read; cancelling
    // the body alone leaves the connection open and downloading.
    const connection = new AbortController();
    const timer = setTimeout(() => connection.abort(), 10_000);
    try {
        const response = await net.fetch(url, { credentials: 'omit', cache: 'no-store', signal: connection.signal })
            .catch(() => { throw new Error('Could not reach the station. Check the URL and your connection.'); });
        const type = mediaType(response.headers.get('content-type'));
        if (!response.ok) throw new Error(`The station returned HTTP ${response.status}.`);
        if (response.body && isStationPlaylist(type, url)) return { type, text: await readPlaylist(response) };
        return { type, name: response.headers.get('icy-name') ?? undefined };
    } finally {
        clearTimeout(timer);
        connection.abort();
    }
}

export const radioRoutes = {
    async radioResolve(input: string) {
        return resolveStation(String(input), probe);
    },
    /** A local URL for the stream, so stations without CORS or HTTPS still play and feed the visualizer. */
    async radioStream(url: string): Promise<string> {
        return registerRadioStream(parseStationUrl(String(url)).href);
    },
    async radioStop(): Promise<void> {
        stopRadioStream();
    },
};
