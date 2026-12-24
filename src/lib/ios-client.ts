import type { Routes } from '../../electron/main';

let routes: Promise<Routes> | undefined;

// Load the shared mobile services after SvelteKit has evaluated the routes.
// Safari can read uninitialized bindings if the route graph awaits this import.
export const iosClient = new Proxy({} as Routes, {
    get(_target, name) {
        if (typeof name !== 'string' || name === 'then') return undefined;
        return async (...args: unknown[]) => {
            const client = await (routes ??= import('./android/client').then(module => module.androidClient));
            const method = Reflect.get(client, name);
            if (typeof method !== 'function') throw new Error(`Unknown iOS route: ${name}`);
            return Reflect.apply(method, client, args);
        };
    },
});
