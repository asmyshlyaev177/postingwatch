import { describe, it, expect, afterEach, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';

const savedSettingsFile = process.env.SETTINGS_FILE;
const cwd = process.cwd();

afterEach(() => {
  process.chdir(cwd);
  if (savedSettingsFile === undefined) delete process.env.SETTINGS_FILE;
  else process.env.SETTINGS_FILE = savedSettingsFile;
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

describe('settingsFile', () => {
  it('reads a relative SETTINGS_FILE from the repo root, whatever the working directory', async () => {
    process.env.SETTINGS_FILE = 'scratch/settings.jsonc';
    process.chdir(os.tmpdir());
    vi.resetModules();
    const { settingsFile, repoRoot } = await import('#src/paths.js');
    expect(settingsFile).toBe(path.join(repoRoot, 'scratch', 'settings.jsonc'));
  });

  it('is settings.jsonc at the repo root when nothing names it', async () => {
    delete process.env.SETTINGS_FILE;
    vi.resetModules();
    const { settingsFile, repoRoot } = await import('#src/paths.js');
    expect(settingsFile).toBe(path.join(repoRoot, 'settings.jsonc'));
  });
});
