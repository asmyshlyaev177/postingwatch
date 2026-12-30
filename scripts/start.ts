// `pnpm start`: a fresh clone to a running API on any OS, with uv, stale bundles and a first run's
// shortcut on the way. `--open` shows the dashboard. The installers use `--prepare`, which stops before
// the API, and `--container-mode`, which only prints where the browsers will run.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { getLocalApiUrl, isApiAnswering } from '@postingwatch/core/api-address';
import { repoRoot, settingsFile } from '@postingwatch/core/paths';
import { RUNDLL32 } from '@postingwatch/core/windows-programs';
import { findUv, installUv, syncSidecar } from '@postingwatch/fetcher/uv';
import { isStale } from './bundle-freshness.js';
import { createDesktopShortcut } from './desktop-shortcut.js';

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
    filter: '@postingwatch/dashboard',
    output: 'packages/dashboard/dist/index.html',
    inputs: ['packages/dashboard', ...SHARED_INPUTS],
  },
  // The extension is not rebuilt here: it loads unpacked into another browser (`pnpm extension`).
];

const say = (message: string): void => console.log(`[start] ${message}`);

/** A failure costs the fetch alone, never the API, so it warns and goes on. */
async function prepareSidecar(): Promise<boolean> {
  let uv = findUv();
  if (!uv) {
    say('uv is not installed: installing it with the installer from https://docs.astral.sh/uv/');
    if (await installUv()) uv = findUv();
  }
  if (!uv) {
    say('WARNING: no uv, so fetching will fail. Install it by hand: https://docs.astral.sh/uv/');
    return false;
  }
  say("checking the browser sidecar's Python packages");
  if (syncSidecar(uv)) return true;
  say("WARNING: the sidecar's packages did not install; the first fetch will retry");
  return false;
}

function buildIfStale({ filter, output, inputs }: Bundle): boolean {
  const root = (file: string): string => path.join(repoRoot, file);
  if (!isStale(root(output), inputs.map(root))) return true;
  say(`building ${filter}`);
  // A shell finds pnpm however it was installed: pnpm.cmd from npm has no .exe to spawn.
  const build = spawnSync(`pnpm --filter ${filter} build`, {
    cwd: repoRoot,
    shell: true,
    stdio: 'inherit',
  });
  if (build.status === 0) return true;
  say(`WARNING: ${filter} did not build; the last build, if any, stays`);
  return false;
}

/** Everything a fetch needs beyond `pnpm install`; false when any part of it failed. */
async function prepare(): Promise<boolean> {
  const isSidecarReady = await prepareSidecar();
  const areBundlesBuilt = BUNDLES.map(buildIfStale).every(Boolean);
  return isSidecarReady && areBundlesBuilt;
}

/** The browser container's image, built by the installer so that the first fetch does not wait on it.
 *  A failure warns only: the API builds it again at its next start. */
async function prepareBrowserImage(): Promise<void> {
  // Imported in place, as in openBrowserContainerView.
  const { resolveContainerMode } = await import('@postingwatch/fetcher/browser-container-deps');
  if ((await resolveContainerMode()) === 'off') return;
  const { buildBrowserImageInTerminal } = await import('@postingwatch/fetcher/browser-container');
  say("building the browser container's image; the first build downloads about 2 GB");
  try {
    await buildBrowserImageInTerminal();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    say(`WARNING: the image did not build, and the next start tries again: ${reason}`);
  }
}

/** Routes postingwatch.localhost to this API through a shared portless proxy, one on 1355 for every
 *  project's .localhost names; returns the proxy's port, or null when it could not be set up. */
function registerPortless(url: string, port: number): string | null {
  // portless dials 127.0.0.1, where an API bound to one LAN address or to ::1 is not listening.
  if (!url.startsWith('http://127.0.0.1:')) {
    say(
      'WARNING: PORTLESS needs API_HOST at 127.0.0.1 or 0.0.0.0; no postingwatch.localhost this time',
    );
    return null;
  }
  // Plain HTTP on 1355: under 1024 portless asks for sudo, and HTTPS adds a CA to the trust store.
  const env = {
    ...process.env,
    PORTLESS_PORT: process.env.PORTLESS_PORT ?? '1355',
    PORTLESS_HTTPS: '0',
  };
  for (const command of ['proxy start', `alias postingwatch ${port} --force`]) {
    const run = spawnSync(`pnpm exec portless ${command}`, {
      cwd: repoRoot,
      env,
      shell: true,
      stdio: 'inherit',
    });
    if (run.status !== 0) {
      say(`WARNING: \`portless ${command}\` failed; no postingwatch.localhost this time`);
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
        headers: { host: `postingwatch.localhost:${proxyPort}` },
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
  const named = `http://postingwatch.localhost:${proxyPort}`;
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

/** The default browser, never PostingWatch's own Brave, which the sidecar closes after every run. */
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

/** The container's browsers have no window on this desktop, so `--open` shows the neko tab too. */
async function openBrowserContainerView(): Promise<void> {
  // Imported in place: it loads config, which runs on import, and no module the CLI imports may.
  const container = await import('@postingwatch/fetcher/browser-container');
  if (!container.isContainerMode()) return;
  say('starting the browser container; its first build may take several minutes');
  try {
    await container.ensureBrowserContainer();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return say(`WARNING: the browser container did not start: ${reason}`);
  }
  openInDefaultBrowser(container.getBrowserViewUrl());
}

/** Before a first start picks where the browsers run: a new Podman on macOS or Windows has no virtual
 *  machine yet, and without one the pick is the desktop. */
async function makePodmanMachine(): Promise<void> {
  const { isContainerModePicked } = await import('@postingwatch/fetcher/browser-container-deps');
  const container = await import('@postingwatch/fetcher/browser-container');
  if (isContainerModePicked() || !container.hasPodmanMachine()) return;
  await container.createPodmanMachine().catch((err: unknown) => {
    const reason = err instanceof Error ? err.message : String(err);
    say(`WARNING: Podman has no virtual machine, so the browsers open on this desktop: ${reason}`);
  });
}

/** For the installer, which installs Brave where the browsers will not run in the container. */
async function printContainerMode(): Promise<void> {
  const { resolveContainerMode } = await import('@postingwatch/fetcher/browser-container-deps');
  await makePodmanMachine();
  console.log(await resolveContainerMode());
}

export async function main(): Promise<void> {
  if (process.argv.includes('--container-mode')) return printContainerMode();
  const shouldOpenDashboard = process.argv.includes('--open');
  // The run that finds no settings.jsonc is the install, so the shortcut is added once, here; the
  // API writes the file itself once it holds the store.
  const isFirstRun = !fs.existsSync(settingsFile);
  const shortcut = isFirstRun ? createDesktopShortcut() : null;
  if (shortcut) say(`added ${shortcut}: it starts PostingWatch and opens the dashboard`);
  await makePodmanMachine();
  if (process.argv.includes('--prepare')) {
    process.exitCode = (await prepare()) ? 0 : 1;
    return prepareBrowserImage();
  }
  const { config } = await import('@postingwatch/core/config');
  const url = getLocalApiUrl(config.api.host, config.api.port);
  if (await isApiAnswering(url)) {
    say(`an API already answers at ${url}; leaving it running`);
    if (!shouldOpenDashboard) return;
    openInDefaultBrowser(url);
    return openBrowserContainerView();
  }
  await prepare();
  const proxyPort = config.portless ? registerPortless(url, config.api.port) : null;
  say(`starting the API: the dashboard is at ${url}`);
  await import('@postingwatch/api/index');
  if (proxyPort) void announcePortlessName(proxyPort);
  if (!shouldOpenDashboard) return;
  await openDashboardWhenUp(url);
  await openBrowserContainerView();
}
