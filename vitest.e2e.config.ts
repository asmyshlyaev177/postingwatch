import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/e2e/**/*.test.ts'],
    environment: 'node',
    // E2E tests require a real Chrome CDP endpoint and are intentionally slow
    testTimeout: 300_000,
    hookTimeout: 120_000,
    // One file at a time as well: every file's runs drive the same browser, and
    // two runs sharing it read each other's tabs.
    fileParallelism: false,
    sequence: { shuffle: false },
  },
});
