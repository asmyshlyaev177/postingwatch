/**
 * Resolves the CDP endpoint of a browser the SeleniumBase sidecar launches, or
 * of one already listening on CHROME_CDP_URL. The sidecar owns launch, stealth
 * and profiles; this file owns the endpoint caches and the `.postingwatch-cdp` record.
 */

import fs from 'node:fs';
import path from 'node:path';
import pRetry from 'p-retry';
import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { launchBrowser, closeBrowser, type CdpEndpoint } from './sidecar.js';
import { findBrowserBinary, getNoBrowserMessage } from './browser-binary.js';
import {
  CONTAINER_BRAVE_BINARY,
  getContainerBrowserArgs,
  isContainerMode,
} from './browser-container.js';
import { listTargets, resetTabsAt } from './tab.js';
import { AUDIO_EXTENSION_DIR } from './anti-bot/sound.js';
import {
  BROWSER_WINDOW_CLASS,
  SEARCH_WINDOW_CLASS,
  getStartupArg,
  getWindowArgs,
  getWindowFile,
  isPlacedByPostingWatch,
  resolveWindowPlan,
  type BrowserProfile,
  type WindowPlan,
} from './window-placement.js';

// ── CDP endpoint resolution ──────────────────────────────────────────────────

let resolvedHost = '';
let resolvedPort = 0;

export function clearCdpEndpointCache(): void {
  resolvedHost = '';
  resolvedPort = 0;
}

// Separate "search" browser endpoint (throwaway Google profile). Resolved lazily
// and cached independently of the main browser so the two never cross-connect.
let searchHost = '';
let searchPort = 0;
// Which profile dir the live search browser was launched with (rotation only).
// '' means "not chosen yet"; resolveSearchCdpEndpoint falls back to the pool head.
let searchProfileDir = '';

function clearSearchCdpEndpointCache(): void {
  searchHost = '';
  searchPort = 0;
}

/** Whether the live search browser already runs on `profileDir`: a rotation keeps it as a warm reuse. */
export const isSearchBrowserOn = (profileDir: string): boolean =>
  !!searchHost && !!searchPort && searchProfileDir === profileDir;

export const getSearchProfileDir = (): string => searchProfileDir;

/** The profile the next search launch binds; shut the live browser down first. */
export function setSearchProfileDir(profileDir: string): void {
  searchProfileDir = profileDir;
}

/**
 * Best-effort: a no-op when nothing is listening. Rotation only — the
 * non-rotating path keeps its browser alive.
 */
export async function shutdownSearchBrowser(): Promise<void> {
  try {
    await closeBrowser('search');
    log('[browser] closed search browser for profile rotation', 'debug');
  } catch (err) {
    log(
      `[browser] search browser close failed: ${err instanceof Error ? err.message : String(err)}`,
      'debug',
    );
  }
  clearSearchCdpEndpointCache();
}

/**
 * The second instance on its own profile and port, so Google queries never run
 * on the user's account. Launched when SEARCH_CDP_URL is not already reachable.
 *
 * With a profile pool it launches on the profile rotateSearchProfile() picked
 * for this run rather than reusing an external browser.
 */
export async function resolveSearchCdpEndpoint(): Promise<{ host: string; port: number }> {
  if (searchHost && searchPort) return { host: searchHost, port: searchPort };
  // Google's sweep and LinkedIn's search start together, and two launches race for one profile.
  searchLaunch ??= launchSearchBrowser().finally(() => {
    searchLaunch = null;
  });
  return searchLaunch;
}

let searchLaunch: Promise<{ host: string; port: number }> | null = null;

async function launchSearchBrowser(): Promise<{ host: string; port: number }> {
  // A single-profile setup reuses an externally-started search browser. Rotation
  // cannot: an external profile is unknown, so it is not part of the pool.
  const rotating = config.searchProfileDirs.length > 1;
  const cfgUrl = new URL(config.searchCdpUrl);
  const cfgHost = cfgUrl.hostname;
  const cfgPort = Number(cfgUrl.port) || config.searchLaunchPort;
  // rotateSearchProfile() sets searchProfileDir; fall back to the pool head when
  // resolve is reached without a prior rotate (e.g. tests, count<=1).
  const profileDir = searchProfileDir || config.searchProfileDirs[0];
  const attach =
    !rotating && (await isListening(cfgHost, cfgPort))
      ? { host: cfgHost, port: cfgPort }
      : await recordedEndpoint(profileDir);
  const endpoint = await pRetry(
    () =>
      launchVisibleBrowser({
        profile: 'search',
        userDataDir: profileDir,
        diskCacheMb: config.searchDiskCacheMb,
        windowClass: SEARCH_WINDOW_CLASS,
        attach,
      }),
    {
      retries: 2,
      minTimeout: 2000,
      onFailedAttempt: ({ error, attemptNumber }) => {
        log(
          `[browser] Search-browser launch attempt ${attemptNumber} failed: ${error.message} — retrying`,
          'debug',
        );
      },
    },
  );
  // Once per launch, not per page: pages share this browser and a reset closed the
  // other's tab. A launch can restore the last session's tabs, or adopt a browser holding them.
  await resetTabsAt(endpoint.host, endpoint.port).catch((err: unknown) => {
    log(
      `[browser] search-browser tab reset failed: ${err instanceof Error ? err.message : String(err)}`,
      'warn',
    );
  });
  searchHost = endpoint.host;
  searchPort = endpoint.port;
  searchProfileDir = profileDir;
  return endpoint;
}

/**
 * SeleniumBase picks the port, so a running browser leaves no address anywhere
 * — and relaunching over a profile it still holds is refused, not retried into
 * success. This file is the only record of it that outlives the run.
 */
const endpointFile = (userDataDir: string): string => path.join(userDataDir, '.postingwatch-cdp');

function rememberEndpoint(userDataDir: string, endpoint: CdpEndpoint): void {
  try {
    fs.writeFileSync(endpointFile(userDataDir), `${endpoint.host}:${endpoint.port}`, 'utf-8');
  } catch (err) {
    log(`[browser] could not record the endpoint: ${String(err)}`, 'debug');
  }
}

/** Only PostingWatch writes this file, so what it names is a browser SeleniumBase
 *  launched — adopting one it did not would drop the stealth silently. */
async function recordedEndpoint(userDataDir: string): Promise<CdpEndpoint | undefined> {
  let record: string;
  try {
    record = fs.readFileSync(endpointFile(userDataDir), 'utf-8').trim();
  } catch {
    return undefined; // never launched from this profile, or it was cleaned out
  }
  const [host, portText] = record.split(':');
  const port = Number(portText);
  if (!host || !port || !(await isListening(host, port))) return undefined;
  log(`[browser] adopting the browser already on ${path.basename(userDataDir)}`);
  return { host, port };
}

/** Whether a CDP endpoint is already answering there. */
async function isListening(host: string, port: number): Promise<boolean> {
  try {
    await listTargets(host, port);
    return true;
  } catch (err) {
    log(
      `[browser] no CDP at ${host}:${port}: ${err instanceof Error ? err.message : String(err)}`,
      'debug',
    );
    return false;
  }
}

// A closed window answers nothing on CDP; nothing announces it, so it is polled.
const BROWSER_CLOSE_POLL_MS = 2000;

/** Resolves once the browser stops answering: closed by hand, or gone with its sidecar. */
export async function waitForBrowserClose(
  host: string,
  port: number,
  pollMs = BROWSER_CLOSE_POLL_MS,
): Promise<void> {
  while (await isListening(host, port)) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

export async function resolveCdpEndpoint(): Promise<CdpEndpoint> {
  if (resolvedHost && resolvedPort) return { host: resolvedHost, port: resolvedPort };

  // No `ps aux` discovery any more: adopting a browser SeleniumBase did not
  // launch drops the stealth silently. An explicit CHROME_CDP_URL still wins.
  const cfgUrl = new URL(config.chromeCdpUrl);
  const cfgHost = cfgUrl.hostname;
  const cfgPort = Number(cfgUrl.port) || 9222;
  const userDataDir = config.chromeUserDataDir;
  const attach = (await isListening(cfgHost, cfgPort))
    ? { host: cfgHost, port: cfgPort }
    : await recordedEndpoint(userDataDir);

  const endpoint = await pRetry(
    () => launchVisibleBrowser({ profile: 'main', userDataDir, attach }),
    {
      retries: 2,
      minTimeout: 2000,
      onFailedAttempt: ({ error, attemptNumber }) => {
        log(
          `[browser] Launch attempt ${attemptNumber} failed: ${error.message} — retrying`,
          'debug',
        );
      },
    },
  );
  resolvedHost = endpoint.host;
  resolvedPort = endpoint.port;
  return endpoint;
}

/**
 * Brave reopens the last session's tabs at launch, and SeleniumBase replaces
 * Default/Preferences before every launch, so no pref can stop it. See CLAUDE.md.
 */
function clearSavedSession(userDataDir: string): void {
  try {
    fs.rmSync(path.join(userDataDir, 'Default', 'Sessions'), { recursive: true, force: true });
  } catch (err) {
    // Warned, because the tabs this profile held come back and pile up.
    log(
      `[browser] could not clear the saved session of ${userDataDir}: ${err instanceof Error ? err.message : String(err)}`,
      'warn',
    );
  }
}

interface LaunchOptions {
  /** Names the browser the sidecar keeps alive, not a profile directory. */
  profile: BrowserProfile;
  userDataDir: string;
  diskCacheMb?: number;
  windowClass?: string;
  /** Attach to a browser already listening there instead of launching one. */
  attach?: CdpEndpoint;
}

interface Placement {
  args: string[];
  startupArg: string;
  windowFile?: string;
}

/** Where the window opens, and the GPU flags in the container, whose openbox maximizes every
 *  postingwatch-* window on its one screen, so this desktop's monitors do not apply there. */
async function getPlacement(profile: BrowserProfile, userDataDir: string): Promise<Placement> {
  if (isContainerMode()) return { args: getContainerBrowserArgs(), startupArg: 'about:blank' };
  // Seeded only when the window needs placing; without it Chromium restores its own bounds. Appended
  // last, so the seed beats SeleniumBase's --window-position=20,54, which is always the primary monitor.
  const windowPlan = await resolveWindowPlan(profile, userDataDir);
  logWindowPlan(profile, windowPlan);
  return {
    args: getWindowArgs(windowPlan),
    startupArg: getStartupArg(profile),
    windowFile: isPlacedByPostingWatch(process.platform) ? getWindowFile(profile) : undefined,
  };
}

function logWindowPlan(profile: BrowserProfile, windowPlan: WindowPlan): void {
  if (windowPlan.seed) {
    const { x, y, width, height } = windowPlan.seed;
    log(
      `[browser] placing the ${profile} browser at ${x},${y}` +
        (width ? ` (${width}x${height})` : '') +
        (windowPlan.useX11 ? ' via XWayland (--ozone-platform=x11)' : ''),
    );
  } else if (windowPlan.useX11) {
    log('[browser] search window: restoring last saved position/size (XWayland)');
  }
}

/**
 * Hands SeleniumBase the binary, profile and flags, and returns the endpoint it
 * bound. The port is its choice: nodriver honours a given port only alongside a
 * host, and that pair means "attach to this" rather than "launch on this".
 */
async function launchVisibleBrowser(opts: LaunchOptions): Promise<CdpEndpoint> {
  const {
    profile,
    userDataDir,
    diskCacheMb = 0,
    windowClass = BROWSER_WINDOW_CLASS,
    attach,
  } = opts;

  // The container ships its own Brave, so this desktop needs none.
  const binary = isContainerMode() ? CONTAINER_BRAVE_BINARY : findBrowserBinary();
  // An attach runs no binary, so a browser this machine lacks is no reason to refuse CHROME_CDP_URL.
  // The binary still goes along when there is one: SeleniumBase reads the browser's kind from it.
  if (attach) {
    log(`[browser] attaching to the browser at ${attach.host}:${attach.port}`);
    return launchBrowser({ profile, userDataDir, binary, ...attach });
  }
  if (!binary) throw new Error(getNoBrowserMessage(config.browserPath));

  // Only the flags SeleniumBase does not already set; see CLAUDE.md "What the
  // sidecar launches with" for the three anti-throttling ones it now owns.
  const args = [
    // PostingWatch manages its own tabs; a killed run must start clean.
    '--disable-session-crashed-bubble',
    '--hide-crash-restore-bubble',
  ];

  // Cache is the bulk of an aged profile, and Chromium trims to the cap on
  // launch. Cookies and history are untouched, so reputation survives.
  if (diskCacheMb > 0) {
    const bytes = Math.round(diskCacheMb * 1024 * 1024);
    args.push(`--disk-cache-size=${bytes}`, `--media-cache-size=${bytes}`);
  }

  // The window's identity (X11: WM_CLASS), so a compositor rule can pin this browser and leave the
  // user's alone. WINDOW_CLASS names every browser alike: the e2e suite needs one rule for all.
  const launchedClass = config.windowClass || windowClass;
  if (launchedClass) args.push(`--class=${launchedClass}`);

  // Populate data/extensions/<id>/ with: pnpm install-extensions
  const extRoot = path.join(config.dataDir, 'extensions');
  const extDirs = fs.existsSync(extRoot)
    ? fs
        .readdirSync(extRoot)
        .map((d) => path.join(extRoot, d))
        .filter((d) => fs.existsSync(path.join(d, 'manifest.json')))
    : [];
  // Always loaded: it keeps the browser muted outside a captcha (anti-bot/sound.ts).
  args.push(`--load-extension=${[AUDIO_EXTENSION_DIR, ...extDirs].join(',')}`);

  const placement = await getPlacement(profile, userDataDir);
  args.push(...placement.args);

  // Brave's wrapper puts ~/.config/brave-flags.conf first, and a distro's --use-gl=desktop there leaves
  // a Wayland browser no WebGL (whoishiring.io renders nothing). A switch's last value wins.
  args.push('--use-gl=angle');
  args.push(placement.startupArg);

  // Restored tabs reload their pages before any reset can close them, and a
  // mid-sweep rotation runs no reset at all, so every launch starts blank.
  clearSavedSession(userDataDir);
  log(`[browser] launching ${binary} on ${userDataDir} via the SeleniumBase sidecar`);
  const { windowFile } = placement;
  const endpoint = await launchBrowser({ profile, userDataDir, binary, args, windowFile });
  rememberEndpoint(userDataDir, endpoint);
  return endpoint;
}

/** Called before each scrape cycle, so tabs don't accumulate. */
export async function closeAllTabs(): Promise<void> {
  try {
    const { host, port } = await resolveCdpEndpoint();
    await resetTabsAt(host, port);
  } catch (err) {
    log(
      `[browser] closeAllTabs failed: ${err instanceof Error ? err.message : String(err)}`,
      'warn',
    );
  }
}

/** Launches one if none is reachable. */
export async function isBrowserReachable(): Promise<boolean> {
  try {
    await resolveCdpEndpoint();
    return true;
  } catch (err) {
    log(
      `[browser] isBrowserReachable failed: ${err instanceof Error ? err.message : String(err)}`,
      'debug',
    );
    return false;
  }
}
