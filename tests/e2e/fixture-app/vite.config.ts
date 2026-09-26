import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // entry-client.tsx is the browser hydration entry
  // entry-server.tsx is used by the Express server via vite.ssrLoadModule()
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:3457',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
});
