import { Capacitor } from '@capacitor/core';

export const isAndroid = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

export const isIOS = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';
export const isMobile = isAndroid || isIOS;
