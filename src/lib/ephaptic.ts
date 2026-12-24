import { connect } from '@ephaptic/client';

import type { Routes } from '../../electron/main';
import { isMobile } from './platform';
import { iosClient } from './ios-client';

// Mobile uses Capacitor services. Desktop keeps its Electron IPC transport.
export const client: Routes = import.meta.env.MODE === 'ios' ? iosClient : isMobile
    ? (await import('./android/client')).androidClient
    : connect();
