import { defineConfig } from 'vitest/config';

// One project for every package: a test imports its own package's sources
// through `#src/*`, which pnpm resolves against the nearest package.json. The
// llm-bench evals have their own config in scripts/llm-bench/.

export default defineConfig({
  resolve: { dedupe: ['react', 'react-dom', 'react-router'] },
  test: {
    // Externalized, state-in-url is loaded by Node and the test file by vite;
    // the two resolvers pick different react-router builds (dashboard CLAUDE.md).
    server: { deps: { inline: ['state-in-url'] } },
    include: ['packages/*/tests/**/*.test.{ts,tsx}', 'tests/*.test.ts'],
    exclude: ['tests/e2e/**', '**/node_modules/**'],
    environment: 'node',
    // Declared tags for --tagsFilter (see scripts in package.json).
    //   llm — hits real Ollama; excluded from `pnpm test`, run via `pnpm test:llm`.
    tags: [{ name: 'llm' }],
  },
});
