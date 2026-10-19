/**
 * uv, the one tool the sidecar needs beyond Node: finding it, installing it and running the
 * sidecar through it. `pnpm start` installs uv and the sidecar's packages ahead of the first fetch.
 */

import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from '@postingwatch/core/paths';
import { ENV_KEYS } from '@postingwatch/core/settings-registry';
import { SECRET_KEYS } from '@postingwatch/core/settings-schema';

export const SIDECAR_SCRIPT = path.join(repoRoot, 'packages', 'browser-sidecar', 'sidecar.py');

const UV_EXE = process.platform === 'win32' ? 'uv.exe' : 'uv';
const INSTALLER_URL = 'https://astral.sh/uv/install.sh';
// Undici waits up to 300 s for a stalled server, and `pnpm start` would wait with it.
const INSTALLER_FETCH_MS = 30_000;

const isSet = (dir: string | undefined): dir is string => !!dir;

/** Where Astral's installer puts uv, in its own order of preference, the same on every OS. */
export function getUvInstallDirs(
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
): string[] {
  const xdgDataBin = env.XDG_DATA_HOME ? path.join(env.XDG_DATA_HOME, '..', 'bin') : undefined;
  const localBin = path.join(home, '.local', 'bin');
  return [env.UV_INSTALL_DIR, env.XDG_BIN_HOME, xdgDataBin, localBin]
    .filter(isSet)
    .map((dir) => path.normalize(dir));
}

/** A version manager's shim with no uv selected is on PATH and still fails, so running is the test. */
const isRunnable = (command: string): boolean =>
  spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0;

/** uv on PATH, else where the installer put it: a shell open since the install lacks the new PATH. */
export function findUv(): string | null {
  const installed = getUvInstallDirs().map((dir) => path.join(dir, UV_EXE));
  return ['uv', ...installed].find(isRunnable) ?? null;
}

/** Null when there is no network, a proxy Node does not use, or a server that stalls. */
async function fetchInstaller(): Promise<string | null> {
  try {
    const res = await fetch(INSTALLER_URL, { signal: AbortSignal.timeout(INSTALLER_FETCH_MS) });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

/** Astral's own installer, fetched here because Ubuntu ships without curl; it adds uv to PATH. */
export async function installUv(): Promise<boolean> {
  if (process.platform === 'win32') {
    const irm = 'irm https://astral.sh/uv/install.ps1 | iex';
    const args = ['-NoProfile', '-ExecutionPolicy', 'ByPass', '-Command', irm];
    return spawnSync('powershell', args, { stdio: 'inherit' }).status === 0;
  }
  const script = await fetchInstaller();
  if (script === null) return false;
  const run = spawnSync('sh', ['-s'], { input: script, stdio: ['pipe', 'inherit', 'inherit'] });
  return run.status === 0;
}

// Without the Command Line Tools, Apple's stubs uv runs open an install dialog, and fail quietly under a
// developer folder that does not exist (fetcher CLAUDE.md). /var/empty stays empty by design.
const MISSING_DEVELOPER_DIR = '/var/empty/no-developer-tools';

const isMacWithoutDeveloperTools = (): boolean =>
  process.platform === 'darwin' &&
  spawnSync('xcode-select', ['-p'], { stdio: 'ignore' }).status !== 0;

// The sidecar's third-party packages and the browsers it launches need none of the secrets, so they never get them.
const SECRET_ENV_KEYS = new Set<string>(SECRET_KEYS.map((key) => ENV_KEYS[key]));

/** A copy of the env without secrets; a Mac that has the tools keeps them, for uv's own install_name_tool. */
export function getUvEnv(
  env: NodeJS.ProcessEnv = process.env,
  isWithoutTools = isMacWithoutDeveloperTools(),
): NodeJS.ProcessEnv {
  const withoutSecrets = Object.fromEntries(
    Object.entries(env).filter(([name]) => !SECRET_ENV_KEYS.has(name)),
  );
  return isWithoutTools
    ? { ...withoutSecrets, DEVELOPER_DIR: MISSING_DEVELOPER_DIR }
    : withoutSecrets;
}

/** `uv run` resolves the PEP 723 header, so there is no venv to manage. */
export function getSidecarArgs(args: string[]): string[] {
  return ['run', '--script', SIDECAR_SCRIPT, ...args];
}

/** Installs the packages the sidecar's first launch would otherwise fetch under its timeout. */
export function syncSidecar(uv: string): boolean {
  const args = ['sync', '--script', SIDECAR_SCRIPT];
  return spawnSync(uv, args, { stdio: 'inherit', env: getUvEnv() }).status === 0;
}
