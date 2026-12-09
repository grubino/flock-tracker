import { Capacitor } from '@capacitor/core';

/**
 * True inside the Android app, which gets the large-text, one-handed UI.
 *
 * To preview it in a desktop browser, run this in the console and reload:
 *   localStorage.setItem('field_mode', '1')
 */
export const isMobileApp: boolean =
  Capacitor.isNativePlatform() || globalThis.localStorage?.getItem('field_mode') === '1';
