import { defineConfig } from 'vitest/config';

// evalite.config.ts has no key for file parallelism, hence this file. One bench at a time:
// they all call the same model, so parallel files only interleave the progress output.
export default defineConfig({
  test: { fileParallelism: false },
});
