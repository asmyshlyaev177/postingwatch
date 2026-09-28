import { fileURLToPath, URL } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// The repo's .env, the one the API reads, and only the two keys asked for: it holds secrets.
const env = loadEnv('', fileURLToPath(new URL('../..', import.meta.url)), [
  'API_HOST',
  'DASHBOARD_PORT',
]);
/** Where `pnpm api` listens. */
const API_URL = `http://127.0.0.1:${env.DASHBOARD_PORT || 3001}`;

export default defineConfig({
  plugins: [react()],
  // `pnpm --filter @jobbot/dashboard dev`: HMR beside `pnpm api`.
  server: { port: 5173, proxy: { '/api': API_URL } },
  // `pnpm dashboard`: the built bundle on 1356, which ufw opens to the phone, and beyond
  // loopback only when .env opens the API so; the one API runs apart, under `pnpm api`.
  preview: {
    port: 1356,
    strictPort: true,
    host: env.API_HOST || '127.0.0.1',
    proxy: { '/api': API_URL },
    // Vite's own CORS answered the extension's preflight with no allow header, before
    // the proxy: the API's policy, extension origins only, is the one that should answer.
    cors: false,
    // How scripts/serve-dashboard.sh tells a dashboard it may replace from the API of
    // `pnpm start`, which holds the same route and must not be killed.
    headers: { 'X-Jobbot-Preview': '1' },
  },
});
