import { fileURLToPath, URL } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { DEFAULT_API_PORT, getLocalApiUrl } from '@jobbot/core/api-address';

// The repo's .env, the one the API reads, and only the two keys asked for: it holds secrets.
const env = loadEnv('', fileURLToPath(new URL('../..', import.meta.url)), [
  'API_HOST',
  'DASHBOARD_PORT',
]);
/** Where `pnpm start` or `pnpm api` listens. */
const API_URL = getLocalApiUrl(
  env.API_HOST || '127.0.0.1',
  Number(env.DASHBOARD_PORT || DEFAULT_API_PORT),
);

export default defineConfig({
  plugins: [react()],
  // `pnpm --filter @jobbot/dashboard dev`: HMR beside the running API, which serves the build.
  server: {
    port: 5173,
    // Sockets too (`ws`). Vite's string form sets `changeOrigin`, and the API refuses a socket
    // whose Origin is not the Host it reached.
    proxy: { '/api': { target: API_URL, ws: true } },
  },
});
