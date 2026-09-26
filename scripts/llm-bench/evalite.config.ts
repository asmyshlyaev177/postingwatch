import { defineConfig } from 'evalite/config';

// Config for the evalite benches in this folder. `.env` is loaded by
// @jobbot/core/config — eval-harness.ts imports it, so the model and endpoint
// match production from any cwd, and a command-line var still wins over the file.
export default defineConfig({
  // Local LLM calls are slow — a 30b model on one case can exceed the 30s default,
  // and a hosted reasoning model on a full-length posting can exceed 180s.
  testTimeout: Number(process.env.EVAL_TIMEOUT_MS ?? 300000),
  // Cases run one-by-one by default. A local Ollama serializes requests at the
  // model level anyway, so concurrency >1 mostly just interleaves the progress
  // output. Bump with EVAL_CONCURRENCY=4 if your backend benefits from it.
  maxConcurrency: Math.max(1, Number(process.env.EVAL_CONCURRENCY ?? 1)),
});
