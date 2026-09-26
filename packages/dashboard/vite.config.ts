import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Only `pnpm --filter @jobbot/dashboard dev` reaches this; run the API beside
    // it with `pnpm api`, which listens on 3001 without the portless proxy.
    proxy: { '/api': 'http://localhost:3001' },
  },
});
