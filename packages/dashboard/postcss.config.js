import { fileURLToPath, URL } from 'node:url';

// Tailwind looks for its config in the working directory; pinned, so the dashboard
// builds and serves the same from the repo root (the e2e suite's Vite) as from here.
export default {
  plugins: {
    tailwindcss: { config: fileURLToPath(new URL('./tailwind.config.js', import.meta.url)) },
    autoprefixer: {},
  },
};
