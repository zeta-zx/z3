/** Disconnect the display from malformed URLs returned by a profile. */
export function profileAvatarUrl(value: unknown): string {
    const candidate = typeof value === 'string' ? value.trim() : '';
    if (!candidate || (!/^https:\/\//i.test(candidate) && !/^\/(?![\\/])/.test(candidate))) return '';
    try {
        const url = new URL(candidate, 'https://wayship.link');
        if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch { /* Use the initial if the URL cannot be parsed. */ }
    return '';
}
