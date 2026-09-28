import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/e2e/**/*.test.ts'],
    environment: 'node',
    // E2E tests require a real Chrome CDP endpoint and are intentionally slow
    testTimeout: 300_000,
    hookTimeout: 120_000,
    // Each file holds its own browser, fixture server, APIs and Vite cache, so files run side
    // by side; within a file, runs share its browser and read its tabs, so they go one at a time.
    fileParallelism: true,
    // Seven carries the ten files in about the time of the longest, a two-minute Google wall.
    maxWorkers: 7,
    sequence: { shuffle: false },
  },
});
