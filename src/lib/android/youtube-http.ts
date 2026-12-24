import { registerPlugin } from '@capacitor/core';

export type MusicNetworkSettings = { wifiOnly: boolean; recover: boolean };

export const youtubeHttp = registerPlugin<{
    request(options: { url: string; method: string; headers: Record<string, string>; data?: BodyInit | null }):
        Promise<{ status: number; type: string; data: string }>;
    status(): Promise<MusicNetworkSettings>;
    configure(options: MusicNetworkSettings): Promise<MusicNetworkSettings>;
}>('ZetaNetwork');
