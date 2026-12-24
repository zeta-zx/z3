export const AUDIO_OPENING_BYTES = 96 * 1024;

const MEDIA_MIME = /^audio\/(?:mp4|webm)(?:\s*;.*)?$/i;

/** Only resolved audio from the provider is eligible for the local media proxy. */
export function trustedAudioUrl(input: string, mimetype: string): URL | null {
    try {
        const url = new URL(input);
        return url.protocol === 'https:' && !url.username && !url.password && !url.port
            && /^(?:[a-z0-9-]+\.)+googlevideo\.com$/.test(url.hostname)
            && url.pathname === '/videoplayback' && MEDIA_MIME.test(mimetype)
            && !/[\r\n]/.test(mimetype)
            ? url : null;
    } catch { return null; }
}

export function mediaByteRange(header: string | null, size: number): { start: number; end: number } | null {
    if (!Number.isSafeInteger(size) || size < 1) return null;
    if (header === null) return { start: 0, end: size - 1 };
    const match = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header);
    if (!match || (!match[1] && !match[2])) return null;
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
    return start <= end ? { start, end } : null;
}
