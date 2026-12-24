/** Share parallel callers and briefly reuse a completed result. Failed lookups stay retryable. */
export function requestCache<K, T>(ttl: number, limit = 48, now = Date.now) {
    const pending = new Map<K, Promise<T>>();
    const values = new Map<K, { value: T; expires: number }>();
    return (key: K, request: () => Promise<T>): Promise<T> => {
        const hit = values.get(key);
        if (hit && hit.expires > now()) {
            values.delete(key);
            values.set(key, hit);
            return Promise.resolve(hit.value);
        }
        values.delete(key);
        const inflight = pending.get(key);
        if (inflight) return inflight;
        const result = Promise.resolve().then(request).then((value) => {
            values.set(key, { value, expires: now() + ttl });
            if (values.size > limit) values.delete(values.keys().next().value!);
            return value;
        }).finally(() => pending.delete(key));
        pending.set(key, result);
        return result;
    };
}
