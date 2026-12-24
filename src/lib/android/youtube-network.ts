// Only anonymous, read-only YouTube operations have interchangeable endpoints.
// Never rewrite signed media URLs or forward account headers to another host.
const catalog = /^\/youtubei\/v1\/(?:search|browse|next|player|config|get_search_suggestions|navigation\/resolve_url|music\/get_search_suggestions)$/;
const script = /^\/s\/player\/[\w-]+\/[\w./-]+\/base\.js$/;
const primary = 'www.youtube.com';
const music = 'music.youtube.com';
const embed = 'www.youtube-nocookie.com';
const unavailable = 'YouTube is unreachable on this network. Try another connection or a downloaded song.';

type Send = (url: string) => Promise<Response>;

function routes(url: URL, method: string) {
    if (url.origin !== 'https://' + primary || url.username || url.password) return;
    if (method === 'POST' && catalog.test(url.pathname)) {
        return { kind: 'api', hosts: [primary, music, 'youtubei.googleapis.com', 'm.youtube.com'] };
    }
    if (method !== 'GET') return;
    if (url.pathname === '/iframe_api') return { kind: 'id', hosts: [primary, embed] };
    if (script.test(url.pathname)) return { kind: 'script', hosts: [primary, embed, music] };
}

export function youtubeNetwork(now = Date.now) {
    const failures = new Map<string, number>();
    const reset = () => failures.clear();
    async function request(raw: string, method: string, headers: Headers, send: Send): Promise<Response> {
        const url = new URL(raw);
        const route = routes(url, method);
        if (!route || ['authorization', 'cookie', 'x-goog-authuser', 'proxy-authorization'].some(key => headers.has(key))) {
            return send(raw);
        }
        for (const host of route.hosts) {
            const key = route.kind + ':' + host;
            if ((failures.get(key) ?? 0) > now()) continue;
            url.hostname = host;
            const bootstrap = route.kind === 'id' && host === embed;
            try {
                const response = await send(bootstrap ? 'https://' + embed + '/embed/' : url.href);
                const type = response.headers.get('content-type')?.toLowerCase() ?? '';
                // A school/router login page can be HTTP 200, even for a JSON POST.
                const html = type.includes('text/html');
                const isBlockPage = html || (route.kind === 'api' && type.includes('text/plain'));
                if (response.ok && bootstrap && html) {
                    const id = (await response.text()).match(/\/s\/player\/([a-zA-Z0-9_-]{8,32})\//)?.[1];
                    // youtubei reads just this escaped identifier from /iframe_api.
                    if (id) return new Response('player\\/' + id + '\\/');
                } else if (!isBlockPage && !bootstrap && response.status < 500 && response.status !== 408) {
                    return response;
                } else if (response.status === 429 || response.status === 401) {
                    return response;
                }
            } catch (error) {
                if (error instanceof Error && error.name === 'AbortError') throw error;
            }
            failures.set(key, now() + 15_000);
        }
        throw new Error(unavailable);
    }
    return { request, reset };
}

export const mobileYoutube = youtubeNetwork();
if (typeof window !== 'undefined') window.addEventListener('online', mobileYoutube.reset);
