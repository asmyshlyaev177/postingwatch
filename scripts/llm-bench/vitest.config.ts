import { defineConfig } from 'vitest/config';

// evalite loads this alongside evalite.config.ts, which owns the timeout and
// the per-file concurrency. One bench file at a time: they all queue against
// the same LLM endpoint, so parallel files only interleave the progress output.
// evalite.config.ts has no key for that, hence the second file.
export default defineConfig({
  test: { fileParallelism: false },
});
