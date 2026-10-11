import { defineConfig } from 'vitest/config';

// Each distro's file boots its own VM from a base image (tests/install/CLAUDE.md). One at a time,
// so the real fetches' Google sweeps never overlap from the same address.
export default defineConfig({
  test: {
    include: ['tests/install/*.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
    hookTimeout: 15 * 60_000,
    fileParallelism: true,
    maxWorkers: 1,
    sequence: { shuffle: false },
  },
});
