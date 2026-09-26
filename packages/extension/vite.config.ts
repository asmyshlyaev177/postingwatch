import { resolve } from 'node:path';
import { bedframe } from '@bedframe/core';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';
import bedframeConfig from './src/_config/bedframe.config';

const { manifest, pages } = bedframeConfig.extension;

export default defineConfig(({ mode }) => ({
  root: resolve(__dirname, 'src'),
  plugins: [bedframe(manifest), preact()],
  build: {
    outDir: resolve(__dirname, 'dist', mode),
    emptyOutDir: true,
    rollupOptions: { input: pages },
  },
}));
