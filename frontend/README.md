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
- Android Studio, or the Android command-line tools, with SDK platform 35.
- The Node version and `npm install` you use for the web app.

### 1. Set up the tunnel (once, on the server)

The tunnel makes the backend reachable by anyone on the internet. Before starting it, set a long random
`SECRET_KEY` in the backend's `.env` and check that API routes require a login.

Install the agent with the command for your system from <https://ngrok.com/download/linux>, then:

```bash
ngrok config add-authtoken <token from the ngrok dashboard>
ngrok http https://localhost:443    # prints your dev domain; Ctrl+C to stop
```

To run it at boot:

```bash
sudo cp ../systemd/flock-tracker-ngrok.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now flock-tracker-ngrok
journalctl -u flock-tracker-ngrok -f
```

The free plan gives one dev domain that stays the same across restarts, with 1 GB of outbound data and
20,000 requests a month. Photos are sent at full size, so they use most of that.
See [free plan limits](https://ngrok.com/docs/pricing-limits/free-plan-limits).

### 2. Set the server address (once, where you build)

```bash
cp .env.android.example .env.android.local
# edit .env.android.local and put in your dev domain
```

### 3. Build

```bash
npm run build:android                      # builds into dist/ and copies it into android/
cd android && ./gradlew assembleDebug      # Windows: gradlew.bat assembleDebug
```

The APK is `android/app/build/outputs/apk/debug/app-debug.apk`. If you build on the server, it can be
downloaded from `/download/apk`. To use Android Studio instead of Gradle, run `npx cap open android`
after `npm run build:android`.

Run `npm run build:android` again after any change to the frontend. Gradle alone packages the last copy.

### Changing the server address

`VITE_API_URL` is only the default. A phone that has logged in before keeps the address it used, so
change **Server URL** on the login screen if the server moves.

## Sign-in providers

See [OAUTH_SETUP.md](OAUTH_SETUP.md).
