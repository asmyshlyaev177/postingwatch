import { defineConfig } from 'vitest/config';

// One project for every package: a test imports its own package's sources through
// `#src/*`, which pnpm resolves against the nearest package.json.

export default defineConfig({
  resolve: { dedupe: ['react', 'react-dom', 'react-router'] },
  test: {
    // Externalized, state-in-url is loaded by Node and the test file by vite;
    // the two resolvers pick different react-router builds (dashboard CLAUDE.md).
    server: { deps: { inline: ['state-in-url'] } },
    include: ['packages/*/tests/**/*.test.{ts,tsx}', 'tests/*.test.ts'],
    exclude: ['tests/e2e/**', '**/node_modules/**'],
    environment: 'node',
  },
});
