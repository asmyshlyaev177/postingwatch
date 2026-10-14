import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { DEFAULT_API_PORT, getLocalApiUrl } from '@postingwatch/core/api-address';
import { settingsFile } from '@postingwatch/core/paths';
import { readSettingsFile } from '@postingwatch/core/settings-file';

// settings.jsonc, the file the API reads, and only the two keys asked for: it holds secrets.
const stored = readSettingsFile(settingsFile).values;
const setting = (key: string): string =>
  process.env[key] ?? (stored[key] === undefined ? '' : String(stored[key]));
/** Where `pnpm start` or `pnpm api` listens. */
const API_URL = getLocalApiUrl(
  setting('API_HOST') || '127.0.0.1',
  Number(setting('DASHBOARD_PORT') || DEFAULT_API_PORT),
);

export default defineConfig({
  plugins: [react()],
  // `pnpm --filter @postingwatch/dashboard dev`: HMR beside the running API, which serves the build.
  server: {
    port: 5173,
    // Sockets too (`ws`). Vite's string form sets `changeOrigin`, and the API refuses a socket
    // whose Origin is not the Host it reached.
    proxy: { '/api': { target: API_URL, ws: true } },
  },
});
