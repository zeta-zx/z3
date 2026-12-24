import { browser } from '$app/environment';
import { client } from '$lib/ephaptic';
import { parseStations, stationTrack, stationStream, type Station } from '$lib/live-radio';
import { playerState, playTrack } from './player.svelte';

const STORAGE_KEY = 'zeta:radio-stations';

class Stations {
    list = $state<Station[]>(this.read());

    private read() {
        if (!browser) return [];
        try { return parseStations(localStorage.getItem(STORAGE_KEY)); }
        catch { return []; }
    }

    private save(list: Station[]) {
        this.list = list;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    }

    /** Check the link, then remember the station it leads to. */
    async add(input: string, name = ''): Promise<Station> {
        const found = await client.radioResolve(input);
        const station = { url: found.url, name: name.trim().slice(0, 80) || found.name };
        const known = this.list.some(({ url }) => url === station.url);
        this.save(known ? this.list.map((item) => item.url === station.url ? station : item) : [...this.list, station]);
        return station;
    }

    remove(station: Station) {
        if (stationStream(playerState.currentTrack?.id) === station.url) playerState.paused = true;
        this.save(this.list.filter(({ url }) => url !== station.url));
    }

    /** Tune the local player without affecting a remote device's transport. */
    toggle(station: Station) {
        if (stationStream(playerState.currentTrack?.id) === station.url) playerState.paused = !playerState.paused;
        else playTrack(stationTrack(station));
    }
}

export const stations = new Stations();
