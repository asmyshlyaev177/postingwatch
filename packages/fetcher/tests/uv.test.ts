import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ENV_KEYS } from '@postingwatch/core/settings-registry';
import { SECRET_KEYS } from '@postingwatch/core/settings-schema';
import { findUv, getUvEnv, getUvInstallDirs, installUv } from '#src/uv.js';

const dirs: string[] = [];
const savedEnv = { ...process.env };

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...savedEnv };
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A fake `uv` in a folder of its own, answering `--version` with `exitCode`. */
function makeFakeUv(exitCode: number): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-uv-'));
  dirs.push(dir);
  const file = path.join(dir, 'uv');
  fs.writeFileSync(file, `#!/bin/sh\necho "uv 0.0.0"\nexit ${exitCode}\n`, { mode: 0o755 });
  return dir;
}

describe('getUvEnv', () => {
  it("points Apple's stubs at a developer folder that does not exist on a Mac without the tools", () => {
    const env = getUvEnv({ PATH: '/usr/bin' }, true);

    expect(env.PATH).toBe('/usr/bin');
    expect(env.DEVELOPER_DIR).toBeTruthy();
    expect(fs.existsSync(env.DEVELOPER_DIR ?? '')).toBe(false);
  });

  it('leaves the environment as it is everywhere else', () => {
    const env = { PATH: '/usr/bin', DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer' };

    expect(getUvEnv(env, false)).toEqual(env);
  });

  const secretEnvKeys = SECRET_KEYS.map((key) => ENV_KEYS[key]);

  it.each([true, false])(
    'drops every secret and keeps PATH (Mac without tools: %s)',
    (isWithoutTools) => {
      const env = {
        PATH: '/usr/bin',
        ...Object.fromEntries(secretEnvKeys.map((name) => [name, 'sk-or-v1-test'])),
      };
      const before = { ...env };

      const result = getUvEnv(env, isWithoutTools);

      expect(secretEnvKeys).toContain('OPENROUTER_API_KEY');
      expect(result.PATH).toBe('/usr/bin');
      for (const name of secretEnvKeys) expect(result).not.toHaveProperty(name);
      expect(env).toEqual(before);
    },
  );
});

describe('getUvInstallDirs', () => {
  it('follows the installer: UV_INSTALL_DIR, XDG_BIN_HOME, XDG_DATA_HOME/../bin, ~/.local/bin', () => {
    const env = { UV_INSTALL_DIR: '/opt/uv', XDG_BIN_HOME: '/x/bin', XDG_DATA_HOME: '/d/share' };
    expect(getUvInstallDirs(env, '/home/u')).toEqual([
      path.normalize('/opt/uv'),
      path.normalize('/x/bin'),
      path.join('/d/share', '..', 'bin'),
      path.join('/home/u', '.local', 'bin'),
    ]);
  });

  it('keeps only ~/.local/bin when none of the variables is set', () => {
    expect(getUvInstallDirs({}, '/home/u')).toEqual([path.join('/home/u', '.local', 'bin')]);
  });
});

// The fakes are shell scripts, which Windows cannot run as `uv`.
describe.skipIf(process.platform === 'win32')('findUv', () => {
  it('passes over a uv on PATH that fails to run, such as a version manager shim', () => {
    const broken = makeFakeUv(1);
    const installed = makeFakeUv(0);
    process.env.PATH = `${broken}${path.delimiter}${process.env.PATH ?? ''}`;
    process.env.XDG_BIN_HOME = installed;
    delete process.env.UV_INSTALL_DIR;

    expect(findUv()).toBe(path.join(installed, 'uv'));
  });

  it('finds uv where the installer put it, for a shell whose PATH predates the install', () => {
    const installed = makeFakeUv(0);
    process.env.PATH = path.dirname(process.execPath);
    process.env.UV_INSTALL_DIR = installed;

    expect(findUv()).toBe(path.join(installed, 'uv'));
  });
});

describe.skipIf(process.platform === 'win32')('installUv', () => {
  it('reports failure, rather than throwing, when the installer cannot be fetched', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    await expect(installUv()).resolves.toBe(false);
  });

  it('bounds the fetch with a timeout, so a stalled server cannot hold up `pnpm start`', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(installUv()).resolves.toBe(false);
    const init = fetchMock.mock.calls[0][1] as RequestInit | undefined;
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });
});
