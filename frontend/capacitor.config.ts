import type { CapacitorConfig } from '@capacitor/cli';
import { existsSync, readFileSync } from 'fs';

// The tunnel drops requests that do not carry this key, before they reach the server. It only
// keeps bots out; logins are what protect the data. It is not a VITE_ name, so it stays out of
// the web bundle.
function appKey(): string {
  if (process.env.APP_KEY) return process.env.APP_KEY;
  const file = '.env.android.local';
  if (!existsSync(file)) return '';
  return readFileSync(file, 'utf8').match(/^APP_KEY=(\S+)/m)?.[1] ?? '';
}

const config: CapacitorConfig = {
  appId: 'com.flocktracker.app',
  appName: 'Flock Tracker',
  // Written by `npm run build:android`. Kept apart from backend/static, which is the live web app.
  webDir: 'dist',
  server: {
    androidScheme: 'https'
  },
  android: {
    // ngrok's free plan shows a warning page to anything that looks like a browser, which would
    // break API calls and images. A non-browser user agent skips it. It also carries the app key.
    overrideUserAgent: ['FlockTrackerAndroid', appKey()].filter(Boolean).join('/')
  }
};

export default config;
