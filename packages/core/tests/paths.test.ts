import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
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

describe('findRepoRoot', () => {
  const makeTree = (): string => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-root-'));
    fs.writeFileSync(path.join(root, 'pnpm-workspace.yaml'), '');
    return root;
  };

  // The same rule finds the root from the source tree under tsx and from dist/ in the bundle.
  it.each([
    ['packages/core/src', ['packages', 'core', 'src']],
    ['dist', ['dist']],
    ['the root itself', []],
  ])('finds the workspace root from %s', async (_name, parts) => {
    const { findRepoRoot } = await import('#src/paths.js');
    const root = makeTree();
    const from = path.join(root, ...parts);
    fs.mkdirSync(from, { recursive: true });
    expect(findRepoRoot(from)).toBe(root);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('throws when no folder above holds pnpm-workspace.yaml', async () => {
    const { findRepoRoot } = await import('#src/paths.js');
    const lone = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-lone-'));
    expect(() => findRepoRoot(lone)).toThrow(/pnpm-workspace\.yaml/);
    fs.rmSync(lone, { recursive: true, force: true });
  });

  it('is this checkout from the source tree', async () => {
    const { repoRoot } = await import('#src/paths.js');
    expect(fs.existsSync(path.join(repoRoot, 'pnpm-workspace.yaml'))).toBe(true);
    expect(repoRoot).toBe(path.resolve(import.meta.dirname, '../../..'));
  });
});
