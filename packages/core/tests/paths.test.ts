import { describe, it, expect, afterEach, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';

const savedEnvFile = process.env.ENV_FILE;
const cwd = process.cwd();

afterEach(() => {
  process.chdir(cwd);
  if (savedEnvFile === undefined) delete process.env.ENV_FILE;
  else process.env.ENV_FILE = savedEnvFile;
  vi.resetModules();
});

describe('resolveFromRoot', () => {
  it('reads a relative path from the repo root, and keeps an absolute one', async () => {
    const { repoRoot, resolveFromRoot } = await import('#src/paths.js');
    expect(resolveFromRoot('data/x')).toBe(path.join(repoRoot, 'data', 'x'));
    const absolute = path.join(os.tmpdir(), 'x');
    expect(resolveFromRoot(absolute)).toBe(absolute);
  });
});

describe('envFile', () => {
  it('reads a relative ENV_FILE from the repo root, whatever the working directory', async () => {
    process.env.ENV_FILE = 'scratch/.env';
    process.chdir(os.tmpdir());
    vi.resetModules();
    const { envFile, repoRoot } = await import('#src/paths.js');
    expect(envFile).toBe(path.join(repoRoot, 'scratch', '.env'));
  });
});
