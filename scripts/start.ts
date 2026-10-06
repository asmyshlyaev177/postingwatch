// `pnpm start`: from a fresh clone to a running API in one command, on any OS. Creates .env (and on
// Windows and macOS the desktop shortcut), installs uv and the sidecar's packages, rebuilds stale
// bundles, runs the API here unless one already answers, and with `--open` shows the dashboard.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { getLocalApiUrl, isApiAnswering } from '@jobbot/core/api-address';
import { envFile, repoRoot } from '@jobbot/core/paths';
import { RUNDLL32 } from '@jobbot/core/windows-programs';
import { findUv, installUv, syncSidecar } from '@jobbot/fetcher/uv';
import { createDesktopShortcut } from './desktop-shortcut.js';
import { isMainModule } from './is-main-module.js';

interface Bundle {
  filter: string;
  /** A file the build writes: its time is when the build ran. */
  output: string;
  inputs: string[];
}

// Both bundle modules of core and api, and a dependency upgrade shows only in the lockfile.
const SHARED_INPUTS = ['packages/core/src', 'packages/api/src', 'pnpm-lock.yaml'];

const BUNDLES: Bundle[] = [
  {
    filter: '@jobbot/dashboard',
    output: 'packages/dashboard/dist/index.html',
    inputs: ['packages/dashboard', ...SHARED_INPUTS],
  },
  // eslint-disable-next-line local/comment-budget
  // {
  //   filter: '@jobbot/extension',
  //   output: 'packages/extension/dist/chrome/manifest.json',
  //   inputs: ['packages/extension', ...SHARED_INPUTS],
  // },
];

const SKIPPED_DIRS = new Set(['node_modules', 'dist']);

const say = (message: string): void => console.log(`[start] ${message}`);

/** True when it created `target`. COPYFILE_EXCL makes the no-overwrite check and the copy one step. */
export function ensureEnvFile(
  target = envFile,
  example = path.join(repoRoot, '.env.example'),
): boolean {
  try {
    fs.copyFileSync(example, target, fs.constants.COPYFILE_EXCL);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
}

function getNewestChange(input: string): number {
  const stat = fs.statSync(input, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) return stat?.mtimeMs ?? 0;
  let newest = 0;
  for (const entry of fs.readdirSync(input, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    newest = Math.max(newest, getNewestChange(path.join(input, entry.name)));
  }
  return newest;
}

/** A build is stale when missing, or older than any file it is built from. */
export function isStale(output: string, inputs: string[]): boolean {
  const built = fs.statSync(output, { throwIfNoEntry: false })?.mtimeMs;
  return built === undefined || inputs.some((input) => getNewestChange(input) > built);
}

/** A failure costs the fetch alone, never the API, so it warns and goes on. */
async function prepareSidecar(): Promise<void> {
  let uv = findUv();
  if (!uv) {
    say('uv is not installed: installing it with the installer from https://docs.astral.sh/uv/');
    if (await installUv()) uv = findUv();
  }
  if (!uv) {
    say('WARNING: no uv, so fetching will fail. Install it by hand: https://docs.astral.sh/uv/');
    return;
  }
  say("checking the browser sidecar's Python packages");
  if (!syncSidecar(uv))
    say("WARNING: the sidecar's packages did not install; the first fetch will retry");
}

function buildIfStale({ filter, output, inputs }: Bundle): void {
  const root = (file: string): string => path.join(repoRoot, file);
  if (!isStale(root(output), inputs.map(root))) return;
  say(`building ${filter}`);
  // A shell finds pnpm however it was installed: pnpm.cmd from npm has no .exe to spawn.
  const build = spawnSync(`pnpm --filter ${filter} build`, {
    cwd: repoRoot,
    shell: true,
    stdio: 'inherit',
  });
  if (build.status !== 0) say(`WARNING: ${filter} did not build; the last build, if any, stays`);
}

/** Routes jobbot.localhost to this API through a shared portless proxy, one on 1355 for every
 *  project's .localhost names; returns the proxy's port, or null when it could not be set up. */
function registerPortless(url: string, port: number): string | null {
  // portless dials 127.0.0.1, where an API bound to one LAN address or to ::1 is not listening.
  if (!url.startsWith('http://127.0.0.1:')) {
    say(
      'WARNING: PORTLESS=1 needs API_HOST at 127.0.0.1 or 0.0.0.0; no jobbot.localhost this time',
    );
    return null;
  }
  // Plain HTTP on 1355: under 1024 portless asks for sudo, and HTTPS adds a CA to the trust store.
  const env = {
    ...process.env,
    PORTLESS_PORT: process.env.PORTLESS_PORT ?? '1355',
    PORTLESS_HTTPS: '0',
  };
  for (const command of ['proxy start', `alias jobbot ${port} --force`]) {
    const run = spawnSync(`pnpm exec portless ${command}`, {
      cwd: repoRoot,
      env,
      shell: true,
      stdio: 'inherit',
    });
    if (run.status !== 0) {
      say(`WARNING: \`portless ${command}\` failed; no jobbot.localhost this time`);
      return null;
    }
  }
  return env.PORTLESS_PORT;
}

/** Polls `check` every half second, and gives up after `attempts`. */
async function waitUntil(check: () => Promise<boolean>, attempts: number): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

/** Asks the proxy for this API's health by name, over 127.0.0.1: Node resolves no .localhost
 *  name on Windows or macOS. */
function isRoutedByProxy(proxyPort: string): Promise<boolean> {
  return new Promise((resolve) => {
    const request = http.get(
      {
        host: '127.0.0.1',
        port: Number(proxyPort),
        path: '/api/health',
        headers: { host: `jobbot.localhost:${proxyPort}` },
        timeout: 2000,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });
}

/** portless says its proxy runs whenever anything holds the port, so the name is announced only
 *  once a request through it reaches this API. */
async function announcePortlessName(proxyPort: string): Promise<void> {
  const named = `http://jobbot.localhost:${proxyPort}`;
  if (await waitUntil(() => isRoutedByProxy(proxyPort), 10)) {
    return say(`the dashboard is also at ${named}`);
  }
  say(`WARNING: ${named} does not reach this API; is something else holding port ${proxyPort}?`);
}

// With no shell between, no character in the URL is special to one.
const URL_OPENERS: Partial<Record<NodeJS.Platform, (url: string) => [string, string[]]>> = {
  darwin: (url) => ['/usr/bin/open', [url]],
  win32: (url) => [RUNDLL32, ['url.dll,FileProtocolHandler', url]],
  linux: (url) => ['xdg-open', [url]],
};

export function getUrlOpener(
  url: string,
  platform: NodeJS.Platform = process.platform,
): [string, string[]] | null {
  return URL_OPENERS[platform]?.(url) ?? null;
}

/** The default browser, never jobbot's own Brave, which the sidecar closes after every run. */
function openInDefaultBrowser(url: string): void {
  const opener = getUrlOpener(url);
  if (!opener) return say(`open ${url} in a browser to see the dashboard`);
  const [command, args] = opener;
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.on('error', (err) => say(`WARNING: could not open ${url}: ${err.message}`));
  child.unref();
}

/** The API listens a moment after its module loads, and a browser sent there sooner shows an error. */
async function openDashboardWhenUp(url: string): Promise<void> {
  if (await waitUntil(() => isApiAnswering(url), 60)) return openInDefaultBrowser(url);
  say(`WARNING: no API answered at ${url}, so the dashboard was not opened`);
}

async function main(): Promise<void> {
  const shouldOpenDashboard = process.argv.includes('--open');
  // The run that creates .env is the install, so Windows and macOS get the desktop shortcut once, here.
  const isFirstRun = ensureEnvFile();
  if (isFirstRun) say(`created ${envFile} from .env.example`);
  const shortcut = isFirstRun ? createDesktopShortcut() : null;
  if (shortcut) say(`added ${shortcut}: it starts jobbot and opens the dashboard`);
  // Only now: config.ts reads .env when it loads.
  const { config } = await import('@jobbot/core/config');
  const url = getLocalApiUrl(config.api.host, config.api.port);
  if (await isApiAnswering(url)) {
    say(`an API already answers at ${url}; leaving it running`);
    if (shouldOpenDashboard) openInDefaultBrowser(url);
    return;
  }
  await prepareSidecar();
  for (const bundle of BUNDLES) buildIfStale(bundle);
  const proxyPort = process.env.PORTLESS === '1' ? registerPortless(url, config.api.port) : null;
  say(`starting the API: the dashboard is at ${url}`);
  await import('@jobbot/api/index');
  if (proxyPort) void announcePortlessName(proxyPort);
  if (shouldOpenDashboard) void openDashboardWhenUp(url);
}

if (isMainModule(import.meta.url)) await main();
