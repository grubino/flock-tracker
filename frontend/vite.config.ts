import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import fs from 'fs'

// The dev server uses HTTPS when the local certificate is there. Builds never need it.
function devHttps() {
  const key = path.resolve(__dirname, '../backend/certs/key.pem')
  const cert = path.resolve(__dirname, '../backend/certs/cert.pem')
  if (!fs.existsSync(key) || !fs.existsSync(cert)) return undefined
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) }
}

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  const android = mode === 'android'

  if (android && command === 'build') {
    // The server address is compiled into the app, so a LAN name from .env must not slip in.
    const env = loadEnv(mode, __dirname, '')
    if (!/^[A-Za-z0-9_-]{32,}$/.test(env.APP_KEY ?? '')) {
      throw new Error('Android builds need APP_KEY in frontend/.env.android.local (see .env.android.example).')
    }
    const url = env.VITE_API_URL ?? ''
    if (!/^https:\/\/[^/]+\.[^/]+$/.test(url)) {
      throw new Error(
        `Android builds need a public https VITE_API_URL with no trailing slash, got "${url}". ` +
          'Set it in frontend/.env.android.local (see .env.android.example).'
      )
    }
  }

  return {
    plugins: [react()],
    build: {
      outDir: path.resolve(__dirname, android ? 'dist' : '../backend/static'),
      emptyOutDir: true,
    },
    server: {
      https: command === 'serve' ? devHttps() : undefined,
      proxy: {
        '/api': {
          target: 'https://flock-tracker',
          changeOrigin: true,
          secure: false,
          ws: true,  // Enable WebSocket proxying
        }
      }
    }
  }
})
