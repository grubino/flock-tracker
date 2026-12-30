import type { CapacitorConfig } from '@capacitor/cli';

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
    // break API calls and images. A non-browser user agent skips it.
    overrideUserAgent: 'FlockTrackerAndroid'
  }
};

export default config;
