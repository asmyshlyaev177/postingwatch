import { defineConfig } from 'evalite/config';

// settings.jsonc comes from @postingwatch/core/config, which eval-harness.ts imports, so the model matches
// production from any cwd, and a command-line var still wins over the file.
export default defineConfig({
  // A hosted reasoning model on a full-length posting can exceed 180s.
  testTimeout: Number(process.env.EVAL_TIMEOUT_MS ?? 300000),
  // Cases run one-by-one by default, which keeps the progress output readable.
  // Bump with EVAL_CONCURRENCY=4 when the provider's rate limit allows it.
  maxConcurrency: Math.max(1, Number(process.env.EVAL_CONCURRENCY ?? 1)),
});
