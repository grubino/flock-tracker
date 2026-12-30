# Flock Tracker frontend

React, TypeScript and Vite. The same code builds the web app and, through Capacitor, the Android app.

## Web app

```bash
npm install
npm run dev      # dev server on port 5173, HTTPS if ../backend/certs has key.pem and cert.pem
npm run build    # writes to ../backend/static, which the backend serves
```

## Android app

The app reaches the backend through an [ngrok](https://ngrok.com) tunnel. ngrok has a publicly trusted
certificate, so the phone needs no self-signed certificate and works away from the farm network.

### You need

- JDK 21. Newer JDKs such as 27 do not work with this project's Gradle version.
  If your default Java is newer, point Gradle at 21 for the build:
  `JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64 ./gradlew assembleDebug` (Ubuntu package `openjdk-21-jdk`).
- Android Studio, or the Android command-line tools, with SDK platform 35.
- The Node version and `npm install` you use for the web app.

### 1. Set up the tunnel (once, on the server)

Only the sandboxed server is meant to be reachable from outside. Set it up first, then the tunnel, as
described in [systemd/README.md](../systemd/README.md). `scripts/setup-tunnel.sh` prints your address
and the app key you need next.

The free ngrok plan gives one dev domain that stays the same across restarts, with 1 GB of outbound data
and 20,000 requests a month. Lists use small thumbnails; opening photos full size uses the most.
See [free plan limits](https://ngrok.com/docs/pricing-limits/free-plan-limits).

### 2. Set the server address and app key (once, where you build)

```bash
cp .env.android.example .env.android.local
# edit .env.android.local: your dev domain, and the app key from setup-tunnel.sh
```

The tunnel lets through only requests that carry the app key, so a build without it cannot connect, and
the build stops if it is missing. The key can be read out of an APK: share the APK with staff only.

### 3. Build

```bash
npm run build:android                      # builds into dist/ and copies it into android/
cd android && ./gradlew assembleDebug      # Windows: gradlew.bat assembleDebug
```

The APK is `android/app/build/outputs/apk/debug/app-debug.apk`. If you build on the server, it can be
downloaded from `/download/apk`. To use Android Studio instead of Gradle, run `npx cap open android`
after `npm run build:android`.

Run `npm run build:android` again after any change to the frontend. Gradle alone packages the last copy.

### After updating the server

Phones need the new app: older builds cannot show photos, which now require a login, and do not send the
app key.

### Changing the server address

`VITE_API_URL` is only the default. A phone that has logged in before keeps the address it used, so
change **Server URL** on the login screen if the server moves.

## Sign-in providers

See [OAUTH_SETUP.md](OAUTH_SETUP.md).
