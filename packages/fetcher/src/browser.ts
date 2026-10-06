/**
 * Resolves the CDP endpoint of a browser the SeleniumBase sidecar launches, or
 * of one already listening on CHROME_CDP_URL. Tabs, extraction and input stay
 * here over CDP — the sidecar owns launch, stealth and profiles only.
 */

import CDP from 'chrome-remote-interface';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import pRetry from 'p-retry';
import { z } from 'zod';
import { config } from '@jobbot/core/config';
import { log } from '@jobbot/core/debug';
import { withTimeout } from '@jobbot/core/utils';
import type { BotWallKind } from '@jobbot/core/types';
import {
  EVALUATE_TIMEOUT_MS,
  detectBotWall,
  evaluateIsolated,
  readBotWall,
  readPageSignals,
  type BotWall,
} from './anti-bot/bot-bypass.js';
import { humanScroll, humanClickSelector, humanType } from './anti-bot/human-input.js';
import { installStealth } from './stealth.js';
import { detectOutage } from './outage.js';
import { pageExtractor } from './page-extractor.js';
import { launchBrowser, closeBrowser, type CdpEndpoint } from './sidecar.js';
import { findBrowserBinary, getNoBrowserMessage } from './browser-binary.js';
import { findScreenLayout, type ScreenLayout, type WorkArea } from './terminal-monitor.js';
import {
  handleBotChallenge,
  alertUserToChallenge,
  revealChallengeTab,
  solveChallengeWidget,
} from './anti-bot/challenge.js';
import type { SiteHandler } from './handlers/types.js';

const CDP_LIST_TIMEOUT_MS = 10_000;

// One budget for navigate and the load event, which are one phase. A commit
// waits on response headers, so a silent server never returns Page.navigate.
const PAGE_LOAD_TIMEOUT_MS = 35_000;

// A detail fetch is bounded in three phases rather than one, so the wait on a
// person is never part of the wait on a renderer. See CLAUDE.md.
const LOAD_PHASE_TIMEOUT_MS =
  PAGE_LOAD_TIMEOUT_MS + // navigate and the load event
  2 * EVALUATE_TIMEOUT_MS + // waitForDomStable, both its evaluates
  10_000; // the warm-up scroll

// Spent only when a challenge is on the page, and mostly on the human — which
// is why it is not folded into the phases that wait on a renderer.
const CHALLENGE_PHASE_TIMEOUT_MS =
  15_000 + // the auto solve's clear poll
  config.botBypass.settleTimeoutMs + // the post-solve settle
  config.botBypass.manualTimeoutMs; // a human solving it

const EXTRACT_PHASE_TIMEOUT_MS =
  2 * EVALUATE_TIMEOUT_MS + // waitForDetailContent, one poll plus its deadline
  15_000; // the three extract evaluates

// ── Types ────────────────────────────────────────────────────────────────────

interface PageContent {
  text: string;
  html: string;
  /** Actual URL the browser landed on — may differ from the requested URL on auth redirects. */
  currentUrl: string;
  /** All unique absolute hrefs extracted from the scoped element. */
  links: string[];
  /** The bot wall the page landed on, if it did. */
  wall: BotWall | null;
}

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

/**
 * Picks this run's aged profile, SEARCH browser only. One already on it is kept
 * as a warm reuse; anything else is shut down so the next launch takes the port.
 *
 * Call once per run (runAllSites). No-op when rotation is off.
 */
export async function rotateSearchProfile(): Promise<void> {
  const pool = config.searchProfileDirs;
  if (pool.length <= 1) return;

  const next = pool[Math.floor(Math.random() * pool.length)];
  if (searchHost && searchPort && searchProfileDir === next) {
    log(`[browser] search profile: reusing live ${path.basename(next)}`);
    return;
  }

  // Different profile (or nothing tracked yet): tear down whatever is on the
  // search port so the launch below binds our chosen profile.
  await shutdownSearchBrowser();
  searchProfileDir = next;
  log(`[browser] search profile for this run: ${path.basename(next)}`);
}

/**
 * Best-effort: a no-op when nothing is listening. Rotation only — the
 * non-rotating path keeps its browser alive.
 */
async function shutdownSearchBrowser(): Promise<void> {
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
 * Mid-run move to another pool profile once one has met its quota: closes the
 * instance so the next launch takes the port. False on a pool of one or fewer.
 */
async function switchToNextSearchProfile(): Promise<boolean> {
  const pool = config.searchProfileDirs;
  if (pool.length <= 1) return false;
  const others = pool.filter((d) => d !== searchProfileDir);
  const next = others[Math.floor(Math.random() * others.length)] ?? pool[0];
  await shutdownSearchBrowser();
  searchProfileDir = next;
  log(`[browser] search profile rotated mid-run to ${path.basename(next)}`);
  return true;
}

/**
 * The second instance on its own profile and port, so Google queries never run
 * on the user's account. Launched when SEARCH_CDP_URL is not already reachable.
 *
 * With a profile pool it launches on the profile rotateSearchProfile() picked
 * for this run rather than reusing an external browser.
 */
async function resolveSearchCdpEndpoint(): Promise<{ host: string; port: number }> {
  if (searchHost && searchPort) return { host: searchHost, port: searchPort };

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
  searchHost = endpoint.host;
  searchPort = endpoint.port;
  searchProfileDir = profileDir;
  return endpoint;
}

/**
 * Every /json/list read. Node's HTTP client carries no default timeout, so a
 * browser that accepts the socket and answers nothing hangs whoever asked.
 */
const listTargets = (host: string, port: number): Promise<CDP.Target[]> =>
  withTimeout(CDP.List({ host, port }), CDP_LIST_TIMEOUT_MS, `CDP.List ${host}:${port}`);

/**
 * SeleniumBase picks the port, so a running browser leaves no address anywhere
 * — and relaunching over a profile it still holds is refused, not retried into
 * success. This file is the only record of it that outlives the run.
 */
const endpointFile = (userDataDir: string): string => path.join(userDataDir, '.jobbot-cdp');

function rememberEndpoint(userDataDir: string, endpoint: CdpEndpoint): void {
  try {
    fs.writeFileSync(endpointFile(userDataDir), `${endpoint.host}:${endpoint.port}`, 'utf-8');
  } catch (err) {
    log(`[browser] could not record the endpoint: ${String(err)}`, 'debug');
  }
}

/** Only jobbot writes this file, so what it names is a browser SeleniumBase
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

// ── Search-window placement (pin to a fixed monitor) ───────────────────────────

interface Monitor {
  index: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface WindowPlacement {
  x: number;
  y: number;
  width?: number;
  height?: number;
}

type WindowBounds = Required<WindowPlacement>;

/**
 * WM_CLASS of the sweep browser: both are Brave, and only this tells them apart
 * for a compositor rule. Under Hyprland a rule is the ONLY thing placing it.
 */
export const SEARCH_WINDOW_CLASS = 'jobbot-search';

// The main browser's class, for the same reason: a session-restore tool can
// then leave every jobbot browser out by class instead of reopening it at login.
export const BROWSER_WINDOW_CLASS = 'jobbot-browser';

interface WindowPlan {
  /** Native Wayland forbids both absolute positioning and Chromium's own
   *  per-profile bounds persistence, so pinning needs XWayland. */
  useX11: boolean;
  /** Seeds the window onto the target monitor. Null omits the flags, so
   *  Chromium restores the profile's last bounds and the user's move survives. */
  seed: WindowPlacement | null;
}

/**
 * From `browser.window_placement` in <profileDir>/Default/Preferences. Null when
 * the profile has never run or saved no placement — the signal to seed one.
 */
export function readSavedWindowCenter(profileDir: string): { x: number; y: number } | null {
  const prefsPath = path.join(profileDir, 'Default', 'Preferences');
  try {
    const raw = fs.readFileSync(prefsPath, 'utf8');
    const prefs = JSON.parse(raw) as {
      browser?: {
        window_placement?: { left?: number; top?: number; right?: number; bottom?: number };
      };
    };
    const wp = prefs.browser?.window_placement;
    if (
      !wp ||
      typeof wp.left !== 'number' ||
      typeof wp.top !== 'number' ||
      typeof wp.right !== 'number' ||
      typeof wp.bottom !== 'number'
    ) {
      return null;
    }
    return { x: Math.round((wp.left + wp.right) / 2), y: Math.round((wp.top + wp.bottom) / 2) };
  } catch {
    // No Preferences yet (fresh profile) or unreadable/malformed — treat as "no
    // saved placement" so we seed the target monitor.
    return null;
  }
}

export const pointInMonitor = (
  p: { x: number; y: number },
  m: Pick<Monitor, 'x' | 'y' | 'width' | 'height'>,
): boolean => p.x >= m.x && p.x < m.x + m.width && p.y >= m.y && p.y < m.y + m.height;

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

/**
 * A data line is ` 2: +*HDMI-A-1 1920/597x1080/336+0+367  HDMI-A-1`, geometry
 * `W/mmWxH/mmH+X+Y`. Exported so the unit tests need no X server.
 */
export function parseXrandrMonitors(output: string): Monitor[] {
  const monitors: Monitor[] = [];
  for (const line of output.split('\n')) {
    // `<idx>: +[*]<name> <W>/<mm>x<H>/<mm>+<X>+<Y>  <name>`
    const m = line.match(/^\s*(\d+):\s+\+\*?(\S+)\s+(\d+)\/\d+x(\d+)\/\d+\+(-?\d+)\+(-?\d+)/);
    if (!m) continue;
    monitors.push({
      index: Number(m[1]),
      name: m[2],
      width: Number(m[3]),
      height: Number(m[4]),
      x: Number(m[5]),
      y: Number(m[6]),
    });
  }
  return monitors;
}

/**
 * Seeds a position only until the profile remembers the right monitor, then
 * leaves it alone. Pinning forces x11: Wayland breaks position and persistence.
 */
export function resolveSearchWindowPlan(profileDir: string): WindowPlan {
  const parseSize = (): { width: number; height: number } | null => {
    const m = config.searchWindowSize.match(/^(\d+)\s*[,x]\s*(\d+)$/);
    return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
  };

  const posMatch = config.searchWindowPosition.match(/^(-?\d+)\s*,\s*(-?\d+)$/);
  const monitorCfg = config.searchMonitor.trim();
  if (!posMatch && !monitorCfg) return { useX11: false, seed: null }; // pinning off

  // XWayland needs an X server; without one there is no pinning at all.
  if (!process.env.DISPLAY) {
    log('[browser] no DISPLAY (X server) — cannot pin/persist search window', 'warn');
    return { useX11: false, seed: null };
  }

  // Hyprland maps onto the FOCUSED monitor and ignores --window-position, so a
  // SEARCH_WINDOW_CLASS rule places it instead and it stays native Wayland.
  if (process.env.HYPRLAND_INSTANCE_SIGNATURE) {
    log(
      `[browser] Hyprland owns window placement — pin the search window with: ` +
        `o.window("^(${SEARCH_WINDOW_CLASS})$", { workspace = "<n> silent", no_initial_focus = true })`,
      'debug',
    );
    return { useX11: false, seed: null };
  }

  // 1. Explicit position override — seed only until the profile remembers bounds.
  if (posMatch) {
    if (readSavedWindowCenter(profileDir)) return { useX11: true, seed: null };
    const size = parseSize();
    return {
      useX11: true,
      seed: { x: Number(posMatch[1]), y: Number(posMatch[2]), ...(size ?? {}) },
    };
  }

  // 2. Pin by monitor name/index via xrandr.
  let monitors: Monitor[];
  try {
    monitors = parseXrandrMonitors(
      execSync('xrandr --listmonitors 2>/dev/null', { encoding: 'utf8' }),
    );
  } catch (err) {
    log(
      `[browser] xrandr unavailable — keeping XWayland so saved bounds persist, but can't seed "${monitorCfg}": ${err instanceof Error ? err.message : String(err)}`,
      'warn',
    );
    return { useX11: true, seed: null };
  }

  const isIndex = /^\d+$/.test(monitorCfg);
  const target = monitors.find((m) =>
    isIndex ? m.index === Number(monitorCfg) : m.name === monitorCfg,
  );
  if (!target) {
    log(
      `[browser] monitor "${monitorCfg}" not found (have: ${monitors.map((m) => m.name).join(', ') || 'none'}) — not seeding search window`,
      'warn',
    );
    return { useX11: true, seed: null };
  }

  // Keep the saved bounds when they are already on target; otherwise seed.
  const savedCenter = readSavedWindowCenter(profileDir);
  if (savedCenter && pointInMonitor(savedCenter, target)) return { useX11: true, seed: null };

  const size = parseSize();
  return {
    useX11: true,
    seed: {
      x: target.x,
      y: target.y,
      width: size?.width ?? target.width,
      height: size?.height ?? target.height,
    },
  };
}

/** Windows and macOS have no compositor rule to place a window, so jobbot places both browsers. */
const isPlacedByJobbot = (platform: NodeJS.Platform): boolean =>
  platform === 'win32' || platform === 'darwin';

/** One file per browser, not per profile, so a rotation's next search profile opens where the user
 *  left the last one. The sidecar writes it while the browser runs. */
export const getWindowFile = (profile: LaunchOptions['profile']): string =>
  path.join(config.dataDir, `window-${profile}.json`);

const windowBoundsSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

export function readSavedWindow(file: string): WindowBounds | null {
  try {
    const saved = windowBoundsSchema.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
    return saved.success ? saved.data : null;
  } catch {
    return null;
  }
}

// Pages lay out to the window, as nothing overrides the viewport, so a window stays wider than the
// 768 px where common CSS frameworks switch to a tablet layout; a 1920 px screen still splits in two.
const MIN_WINDOW_WIDTH = 960;

/** Side by side, the main browser on the left; on a screen too narrow for both they overlap. */
export function getDefaultPlacement(
  area: WorkArea,
  profile: LaunchOptions['profile'],
): WindowBounds {
  const width = Math.min(area.width, Math.max(Math.ceil(area.width / 2), MIN_WINDOW_WIDTH));
  const x = profile === 'main' ? area.x : area.x + area.width - width;
  return { x, y: area.y, width, height: area.height };
}

/** Where the user left the window while that is still on a screen, else beside the other browser on
 *  the screen of jobbot's terminal. A screen since unplugged would leave the window out of sight. */
export function pickPlacement(
  layout: ScreenLayout,
  saved: WindowBounds | null,
  profile: LaunchOptions['profile'],
): WindowBounds | null {
  const center = saved && { x: saved.x + saved.width / 2, y: saved.y + saved.height / 2 };
  if (center && layout.screens.some((screen) => pointInMonitor(center, screen))) return saved;
  return layout.terminal && getDefaultPlacement(layout.terminal, profile);
}

/** Windows and macOS: where the user left each browser, or side by side on the terminal's monitor,
 *  found from the parent, as the fetcher's own console has no window. Linux pins the search one. */
export async function resolveWindowPlan(
  profile: LaunchOptions['profile'],
  profileDir: string,
  platform: NodeJS.Platform = process.platform,
): Promise<WindowPlan> {
  if (isPlacedByJobbot(platform)) {
    const layout = await findScreenLayout(process.ppid, platform);
    const saved = readSavedWindow(getWindowFile(profile));
    return { useX11: false, seed: layout && pickPlacement(layout, saved, profile) };
  }
  return profile === 'search' ? resolveSearchWindowPlan(profileDir) : { useX11: false, seed: null };
}

/** Ozone is Chromium's Linux display layer; Windows and macOS have one display server each. */
function getOzonePlatformArg(
  plan: WindowPlan,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | null {
  if (platform === 'win32' || platform === 'darwin') return null;
  if (plan.useX11) return '--ozone-platform=x11';
  if (env.WAYLAND_DISPLAY) return '--ozone-platform=wayland';
  return env.DISPLAY ? '--ozone-platform=x11' : null;
}

export function getWindowArgs(
  plan: WindowPlan,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const ozone = getOzonePlatformArg(plan, env, platform);
  const args = ozone ? [ozone] : [];
  if (!plan.seed) return args;
  const { x, y, width, height } = plan.seed;
  args.push(`--window-position=${x},${y}`);
  if (width && height) args.push(`--window-size=${width},${height}`);
  return args;
}

// ── Browser launch ────────────────────────────────────────────────────────────

/** On macOS a window Brave opens itself takes the focus, and the search browser relaunches at every
 *  rotation, so the sidecar opens its window in the background (CLAUDE.md, "A run may not take..."). */
export function getStartupArg(
  profile: LaunchOptions['profile'],
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === 'darwin' && profile === 'search' ? '--no-startup-window' : 'about:blank';
}

interface LaunchOptions {
  /** Names the browser the sidecar keeps alive, not a profile directory. */
  profile: 'main' | 'search';
  userDataDir: string;
  diskCacheMb?: number;
  windowClass?: string;
  /** Attach to a browser already listening there instead of launching one. */
  attach?: CdpEndpoint;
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

  const binary = findBrowserBinary();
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
    // jobbot manages its own tabs; a killed run must start clean.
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
  if (extDirs.length) args.push(`--load-extension=${extDirs.join(',')}`);

  // Seeded only when the window needs placing; without it Chromium restores its own bounds. Appended
  // last, so the seed beats SeleniumBase's --window-position=20,54, which is always the primary monitor.
  const windowPlan = await resolveWindowPlan(profile, userDataDir);
  args.push(...getWindowArgs(windowPlan));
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

  // Brave's wrapper puts ~/.config/brave-flags.conf first, and Omarchy's --use-gl=desktop leaves a
  // Wayland browser no WebGL (whoishiring.io renders nothing). A switch's last value wins.
  args.push('--use-gl=angle');
  args.push(getStartupArg(profile));

  // Restored tabs reload their pages before any reset can close them, and a
  // mid-sweep rotation runs no reset at all, so every launch starts blank.
  clearSavedSession(userDataDir);
  log(`[browser] launching ${binary} on ${userDataDir} via the SeleniumBase sidecar`);
  const windowFile = isPlacedByJobbot(process.platform) ? getWindowFile(profile) : undefined;
  const endpoint = await launchBrowser({ profile, userDataDir, binary, args, windowFile });
  rememberEndpoint(userDataDir, endpoint);
  return endpoint;
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Background by default, so it never steals focus. `background=false` only for
 * real CDP input: a hidden tab's widget drops `Input.dispatchMouseEvent`.
 */
/** Exported for the focus test: a foreground tab raises the user's window. */
export async function newBackgroundTab(
  host: string,
  port: number,
  background = true,
): Promise<{ id: string }> {
  // Target.createTarget may not register its WebSocket route at once, so probe
  // until connectable; CDP.New is the synchronous fallback, always foreground.
  let targetId: string | null = null;
  try {
    // Retried because the browser-level connect throws a transient 500 under
    // load, and taking the fallback for one of those raises the user's window.
    targetId = await pRetry(
      async () => {
        const browser = await withTimeout(CDP({ host, port }), 10_000, 'CDP browser-level connect');
        try {
          const result = await withTimeout(
            (
              browser as unknown as {
                Target: {
                  createTarget: (o: {
                    url: string;
                    background: boolean;
                  }) => Promise<{ targetId: string }>;
                };
              }
            ).Target.createTarget({ url: 'about:blank', background }),
            10_000,
            'Target.createTarget',
          );
          return result.targetId;
        } finally {
          await browser.close().catch(() => {});
        }
      },
      { retries: 3, minTimeout: 200 },
    );
  } catch (err) {
    log(
      `[browser] Target.createTarget failed: ${err instanceof Error ? err.message : String(err)} — falling back to CDP.New, which opens in the foreground`,
      'warn',
    );
  }

  if (targetId) {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      try {
        const probe = await withTimeout(CDP({ host, port, target: targetId }), 1_000, 'tab probe');
        await probe.close().catch(() => {});
        return { id: targetId };
      } catch {
        await sleep(100);
      }
    }
    log(
      `[browser] background target ${targetId} not connectable within 3 s — falling back to CDP.New`,
      'debug',
    );
  }

  // Fallback: CDP.New (HTTP /json/new) registers the WebSocket route synchronously.
  const fallback = await withTimeout(
    CDP.New({ host, port, url: 'about:blank' }),
    10_000,
    'CDP.New fallback',
  );
  if (!fallback?.id) throw new Error('CDP.New returned no target id');
  return { id: fallback.id };
}

/**
 * Each guest scrape looks like a fresh session, or LinkedIn fingerprints it and
 * starts walling. Scoped to the site's domain, so other logins survive.
 */
async function clearSessionForUrl(client: CDP.Client, url: string): Promise<void> {
  const host = new URL(url).hostname;
  const labels = host.split('.');
  const base = labels.length > 2 ? labels.slice(-2).join('.') : host;
  const api = client as unknown as {
    Network: {
      getAllCookies: () => Promise<{
        cookies: Array<{ name: string; domain: string; path: string }>;
      }>;
      deleteCookies: (o: { name: string; domain?: string; path?: string }) => Promise<unknown>;
    };
    Storage: {
      clearDataForOrigin: (o: { origin: string; storageTypes: string }) => Promise<unknown>;
    };
  };
  try {
    const { cookies } = await api.Network.getAllCookies();
    await Promise.all(
      cookies
        .filter((ck) => ck.domain.replace(/^\./, '').endsWith(base))
        .map((ck) =>
          api.Network.deleteCookies({ name: ck.name, domain: ck.domain, path: ck.path }).catch(
            () => {},
          ),
        ),
    );
    await api.Storage.clearDataForOrigin({
      origin: new URL(url).origin,
      storageTypes: 'all',
    }).catch(() => {});
  } catch (err) {
    log(
      `[browser] clearSessionForUrl(${host}) failed: ${err instanceof Error ? err.message : err}`,
      'debug',
    );
  }
}

/**
 * Navigates (reusing an existing tab at the same origin+path), waits for the
 * page to settle, then extracts text + compact HTML from `selector`.
 *
 * `interactiveExtract` runs Node-side, `extractLinks` is injected into the page.
 * Without either, links come from a plain `a[href]` walk.
 */
export async function extractPageContent(
  url: string,
  selector = 'body',
  waitMs = 1300,
  handler?: SiteHandler,
  onLinks?: (urls: string[]) => void,
): Promise<PageContent> {
  const idleTimeoutMs = handler?.networkIdleTimeoutMs;
  // A hidden tab drops Input.dispatchMouseEvent, so real input must select the
  // tab, which raises the window. Synthetic events keep the run in the background.
  const realInput = handler?.humanInput ?? config.humanInput;
  // Search handlers use the throwaway browser; detail pages stay on the main one.
  // `let` because a rotation relaunches on the same port and finally must clean up.
  let { host, port } = handler?.useSearchBrowser
    ? await resolveSearchCdpEndpoint()
    : await resolveCdpEndpoint();

  // An adopted search browser still holds whatever its last run left open.
  if (handler?.useSearchBrowser) {
    await resetTabsAt(host, port).catch((err) => {
      log(
        `[browser] search-browser tab reset failed: ${err instanceof Error ? err.message : String(err)}`,
        'debug',
      );
    });
  }

  // Never an open tab with the same path: the four Indeed searches share /jobs,
  // so one read another's results and closed the tab under its captcha solve.
  const { tabId, client } = await pRetry(
    async () => {
      // Foreground only for the search sweep's real input; anything else would
      // pull the window forward for a tab nobody is looking at.
      const { id } = await newBackgroundTab(host, port, !(handler?.useSearchBrowser && realInput));
      return { tabId: id, client: (await CDP({ host, port, target: id })) as CDP.Client };
    },
    {
      retries: 2,
      onFailedAttempt: ({ error, attemptNumber }) => {
        log(
          `[browser] extractPageContent connect attempt ${attemptNumber} failed for ${url}: ${error.message} — retrying`,
          'debug',
        );
      },
    },
  );
  // Mutable so ctx.rotateSearchProfile can swap the connection mid-sweep. A
  // non-search handler never rotates, so these stay pinned to the original.
  let activeClient = client;
  let activeTabId = tabId;
  try {
    const { Page, Network } = client;
    await Promise.all([Network.enable(), Page.enable()]);
    await installStealth(client);

    if (handler?.clearSessionBeforeFetch) await clearSessionForUrl(client, url);
    // Before navigate, so no events are missed.
    const idlePromise = waitForNetworkIdle(client, waitMs, idleTimeoutMs);
    await Page.navigate({ url });
    // Heavy SPAs sometimes never fire `load` within 30s, so a timeout warns and
    // falls through to networkIdle + handler polling.
    await withTimeout(Page.loadEventFired(), 30_000, url).catch((err) => {
      log(
        `[browser] load event not fired for ${url}: ${err instanceof Error ? err.message : err} — continuing`,
        'warn',
      );
    });
    await idlePromise;
    await warmupScroll(client, handler?.humanInput ?? config.humanInput);
    await handleBotChallenge(client, {
      profile: handler?.useSearchBrowser ? 'search' : 'main',
      targetId: tabId,
    }).catch((err) => {
      log(
        `[browser] bot-challenge handler threw: ${err instanceof Error ? err.message : err}`,
        'warn',
      );
    });

    let links: string[] = [];

    const needsCtx = handler?.interactiveExtract || handler?.applyFilters;
    if (needsCtx) {
      const evaluate = async (expression: string) => {
        const r = await withTimeout(
          activeClient.Runtime.evaluate({ expression, returnByValue: true }),
          EVALUATE_TIMEOUT_MS,
          'ctx.evaluate',
        );
        return r?.result?.value;
      };
      const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
      const syntheticClick = async (selector: string) => {
        await evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);
      };
      const syntheticType = async (selector: string, text: string) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return false;
          el.focus();
          el.value = ${JSON.stringify(text)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`);
      };
      const ctx = {
        evaluate,
        sleep,
        waitMs,
        humanScroll: async (deltaY: number, selector?: string) => {
          if (!realInput) {
            const sel = selector ? JSON.stringify(selector) : 'null';
            await evaluate(`(() => {
              const sel = ${sel};
              const el = sel ? document.querySelector(sel) : null;
              if (el) el.scrollTop += ${deltaY};
              else window.scrollBy(0, ${deltaY});
            })()`);
            return;
          }
          await humanScroll(activeClient, { deltaY, selector });
        },
        humanClick: async (selector: string, index = 0) => {
          if (!realInput) {
            return (await evaluate(`(() => {
              const els = document.querySelectorAll(${JSON.stringify(selector)});
              const el = els[${index}];
              if (!el) return false;
              el.click();
              return true;
            })()`)) as boolean;
          }
          return humanClickSelector(activeClient, selector, index);
        },
        type: async (selector: string, text: string) => {
          if (!realInput) return syntheticType(selector, text);
          await humanType(activeClient, selector, text);
        },
        click: async (selector: string) => {
          if (!realInput) return syntheticClick(selector);
          const ok = await humanClickSelector(activeClient, selector);
          if (!ok) await syntheticClick(selector);
        },
        waitFor: async (selector: string, timeoutMs = 10_000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const found = await evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
            if (found) return true;
            await sleep(200);
          }
          return false;
        },
        alertChallenge: async (message: string) => {
          await alertUserToChallenge(activeClient, message);
        },
        solveChallenge: () =>
          solveChallengeWidget({
            profile: handler?.useSearchBrowser ? 'search' : 'main',
            targetId: activeTabId,
          }),
        emitLinks: onLinks,
        // Search-browser path only: swap onto a different aged profile mid-sweep.
        rotateSearchProfile: handler?.useSearchBrowser
          ? async () => {
              // No-op, keeping the live connection, when there is no pool.
              if (!(await switchToNextSearchProfile())) return;
              await withTimeout(activeClient.close(), 5_000, 'rotate: close old client').catch(
                () => {},
              );
              // resolveSearchCdpEndpoint launches the just-selected profile.
              const ep = await resolveSearchCdpEndpoint();
              host = ep.host;
              port = ep.port;
              const fresh = await pRetry(
                async () => {
                  const t = await newBackgroundTab(host, port, !realInput);
                  const c = (await CDP({ host, port, target: t.id })) as CDP.Client;
                  return { id: t.id, client: c };
                },
                { retries: 2, minTimeout: 500 },
              );
              await Promise.all([fresh.client.Network.enable(), fresh.client.Page.enable()]);
              await installStealth(fresh.client);
              // Only a tab taking real input has to be the selected one.
              if (realInput) await fresh.client.Page.bringToFront().catch(() => {});
              activeClient = fresh.client;
              activeTabId = fresh.id;
            }
          : undefined,
      };
      // Only with real input, since selecting the tab raises the window. Without
      // it, synthetic events run and the lifecycle state is re-asserted.
      if (realInput) {
        await activeClient.Page.bringToFront().catch(() => {});
      } else {
        await activeClient.Page.setWebLifecycleState({ state: 'active' }).catch(() => {});
      }
      if (handler?.applyFilters) await handler.applyFilters(ctx);
      if (handler?.interactiveExtract) links = await handler.interactiveExtract(ctx);
    }

    const extractLinksStr =
      !handler?.interactiveExtract && handler?.extractLinks
        ? handler.extractLinks.toString()
        : 'null';
    const value = await evaluateIsolated<Omit<PageContent, 'wall'>>(
      activeClient,
      `(${pageExtractor.toString()})(${JSON.stringify(selector)}, ${extractLinksStr}, false, 40000)`,
    );
    if (!value) return { text: '', html: '', currentUrl: url, links, wall: null };
    if (handler?.interactiveExtract) value.links = links;
    const wall = await readBotWall(activeClient).catch(() => null);
    if (wall) log(`[browser] bot ${wall.kind} on ${value.currentUrl} (${wall.evidence})`, 'warn');
    if (wall?.kind === 'challenge') await revealChallengeTab(activeClient);
    return { ...value, wall };
  } finally {
    // The CURRENT connection, which a mid-sweep rotation may have replaced.
    await withTimeout(activeClient.close(), 5_000, 'client.close').catch(() => {});
    if (handler?.useSearchBrowser) {
      // Closing the search browser's only tab would exit it and force a
      // relaunch next cycle, so leave a fresh blank one behind.
      await resetTabsAt(host, port).catch((err: unknown) => {
        // Logged because tabs surviving a sweep is the visible symptom of this.
        log(
          `[browser] search-browser tab reset failed: ${err instanceof Error ? err.message : String(err)}`,
          'warn',
        );
      });
    } else {
      await withTimeout(CDP.Close({ host, port, id: activeTabId }), 5_000, 'CDP.Close').catch(
        () => {},
      );
    }
  }
}

/** Self-contained — injected into the page context. */
function pageMetaExtractor(): { title: string; date: string; resolvedUrl: string } {
  // ── Title ────────────────────────────────────────────────────────────────

  // document.title reads "Job Title - Company" more often than h1, which picks up
  // nav headings. og:title is sometimes boilerplate, so it comes last.
  const docTitle = document.title?.trim();
  const h1 = document.querySelector('h1')?.textContent?.trim();
  const ogTitle = document
    .querySelector('meta[property="og:title"]')
    ?.getAttribute('content')
    ?.trim();
  const title = h1 || docTitle || ogTitle || '';

  // ── Date ─────────────────────────────────────────────────────────────────
  let date = '';

  // 1. JSON-LD datePosted — most reliable (Greenhouse, Ashby, Lever).
  const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
  for (const script of scripts) {
    try {
      const raw: unknown = JSON.parse(script.textContent ?? '');
      const rawObj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
      const items: unknown[] = Array.isArray(raw)
        ? raw
        : Array.isArray(rawObj?.['@graph'])
          ? (rawObj['@graph'] as unknown[])
          : [raw];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const t = obj['@type'];
        if (t !== 'JobPosting' && !(Array.isArray(t) && (t as string[]).includes('JobPosting')))
          continue;
        if (typeof obj.datePosted === 'string') {
          date = obj.datePosted;
          break;
        }
      }
    } catch {
      // malformed JSON-LD — skip
    }
    if (date) break;
  }

  // 2. OpenGraph / standard meta tags
  if (!date) {
    const meta = document.querySelector(
      'meta[property="article:published_time"], meta[name="date"], meta[itemprop="datePosted"]',
    );
    date = meta?.getAttribute('content')?.trim() || '';
  }

  // 3. "Posted N days ago" / "Posted today" in the body text.
  if (!date) {
    const bodyText = document.body?.innerText ?? '';
    const match = bodyText.match(
      /posted:?\s+(today|yesterday|just\s+now|\d+\s+(?:hour|day|week|month)s?\s+ago|\d{1,2}\/\d{1,2}\/\d{2,4}|\w+\s+\d{1,2},?\s+\d{4})/i,
    );
    if (match) date = match[1];
  }

  return { title, date, resolvedUrl: window.location.href };
}

/** Self-contained — injected into the page context. Returns body HTML with
 *  scripts/styles stripped so handlers can run DOM selectors via cheerio. */
function htmlExtractor(maxChars: number): string {
  const clone = document.body.cloneNode(true) as Element;
  // Lever and Jobvite embed their JobPosting data in <body>, not <head>.
  clone
    .querySelectorAll('script:not([type="application/ld+json"]),style,noscript,svg')
    .forEach((n) => n.remove());
  // <head> JSON-LD feeds parseDetailPage, and <title> recovers the document title
  // when hydration is partial. Small enough to keep while body scripts are stripped.
  const headJsonLd = [...document.head.querySelectorAll('script[type="application/ld+json"]')]
    .map((s) => s.outerHTML)
    .join('');
  const titleEl = document.head.querySelector('title');
  const titleHtml = titleEl ? titleEl.outerHTML : '';
  const ogTitleEl = document.head.querySelector('meta[property="og:title"]');
  const ogTitleHtml = ogTitleEl ? ogTitleEl.outerHTML : '';
  return (titleHtml + ogTitleHtml + headJsonLd + (clone.innerHTML ?? '')).slice(0, maxChars);
}

type Navigation = 'none' | 'sent' | 'answered';

/** Why a dropped tab's posting waits for the next fetch; once the page arrived, its read stands. */
function unreadReason(navigation: Navigation, lostTab: boolean): string | undefined {
  if (navigation === 'answered') return undefined;
  if (lostTab) return 'tab died';
  return navigation === 'sent' ? 'no answer' : 'tab stuck before the request';
}

/** forEachPage over `workers` tabs pulling from a shared URL queue. */
export async function forEachPageParallel(
  urls: string[],
  workers: number,
  waitMs: number,
  callback: (
    url: string,
    text: string,
    meta: {
      title: string;
      date: string;
      resolvedUrl: string;
      botWall?: BotWallKind;
      retryReason?: string;
      html: string;
      networkIdleTimedOut?: boolean;
    },
  ) => Promise<boolean | void>,
  networkIdleTimeoutMs?: number,
  waitForDetailContent?: (evaluate: (expression: string) => Promise<unknown>) => Promise<void>,
  humanInput?: boolean,
  skipNetworkIdle?: boolean,
  clearSessionBeforeFetch?: boolean,
  detailRetries?: number,
): Promise<void> {
  if (urls.length === 0) return;

  const { host, port } = await resolveCdpEndpoint();
  const queue = [...urls];
  let abort = false;

  // One posting's failure skips that posting — it must not kill the pool and
  // strand its tabs. Matches forEachDetailHttp/forEachDetailCached in scraper.ts.
  const deliver = async (
    ...args: Parameters<typeof callback>
  ): Promise<boolean | void | undefined> => {
    try {
      return await callback(...args);
    } catch (err) {
      log(
        `[browser]   detail callback failed for ${args[0]}: ${err instanceof Error ? err.message : String(err)}`,
        'warn',
      );
    }
  };

  async function runTab(): Promise<void> {
    const { tabId, client } = await pRetry(
      async () => {
        const blankTarget = await withTimeout(newBackgroundTab(host, port), 10_000, 'CDP.New');
        const id = blankTarget.id;
        const c = await withTimeout(CDP({ host, port, target: id }), 10_000, 'CDP connect');
        return { tabId: id, client: c as CDP.Client };
      },
      {
        retries: 2,
        onFailedAttempt: ({ error, attemptNumber }) => {
          log(
            `[browser] forEachPageParallel tab connect attempt ${attemptNumber} failed: ${error.message} — retrying`,
            'debug',
          );
        },
      },
    );
    try {
      const { Page, Runtime, Network } = client;
      await withTimeout(Promise.all([Network.enable(), Page.enable()]), 10_000, 'enable domains');
      await installStealth(client);

      while (queue.length > 0 && !abort) {
        const url = queue.shift()!;
        // LinkedIn intermittently serves blank/challenge pages under load. A
        // dead CDP socket is not retryable and breaks out immediately.
        const maxAttempts = 1 + Math.max(0, detailRetries ?? 0);
        let text = '';
        let tabDead = false;
        let lostTab = false;
        let navigation: Navigation = 'none';
        let navigationError: string | undefined;
        let networkIdleTimedOut = false;
        let meta: {
          title: string;
          date: string;
          resolvedUrl: string;
          botWall?: BotWallKind;
          retryReason?: string;
          html: string;
        } = { title: '', date: '', resolvedUrl: '', html: '' };

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          text = '';
          tabDead = false;
          lostTab = false;
          navigation = 'none';
          navigationError = undefined;
          networkIdleTimedOut = false;
          meta = { title: '', date: '', resolvedUrl: '', html: '' };
          const loadPage = async (): Promise<void> => {
            if (clearSessionBeforeFetch) await clearSessionForUrl(client, url);
            // Before navigate, so load-time requests are captured. skipNetworkIdle
            // handlers gate on waitForDetailContent: their beacons never go quiet.
            const idlePromise = skipNetworkIdle
              ? Promise.resolve({ timedOut: false })
              : waitForNetworkIdle(client, waitMs, networkIdleTimeoutMs);
            // One deadline across both: whatever the commit spends, the load
            // event gets the rest of the phase rather than a fresh budget.
            const loadDeadline = Date.now() + PAGE_LOAD_TIMEOUT_MS;
            navigation = 'sent';
            ({ errorText: navigationError } = await withTimeout(
              Page.navigate({ url }),
              PAGE_LOAD_TIMEOUT_MS,
              `navigate ${url}`,
            ));
            navigation = 'answered';
            const loadLeft = Math.max(0, loadDeadline - Date.now());
            await withTimeout(Page.loadEventFired(), loadLeft, url).catch((err) => {
              log(
                `[browser]   forEachPageParallel: load event not fired for ${url}: ${err instanceof Error ? err.message : err} — continuing`,
                'warn',
              );
            });
            ({ timedOut: networkIdleTimedOut } = await idlePromise);
            if (!skipNetworkIdle) await waitForDomStable(client, url);
            await warmupScroll(client, humanInput ?? config.humanInput);
          };

          const clearChallenge = async (): Promise<void> => {
            await handleBotChallenge(client, { profile: 'main', targetId: tabId }).catch((err) => {
              log(
                `[browser]   forEachPageParallel: bot-challenge handler threw: ${err instanceof Error ? err.message : err}`,
                'warn',
              );
            });
          };

          const extractPage = async (): Promise<void> => {
            if (waitForDetailContent) {
              const evalFn = async (expression: string): Promise<unknown> => {
                const r = await withTimeout(
                  Runtime.evaluate({ expression, returnByValue: true }),
                  EVALUATE_TIMEOUT_MS,
                  'waitForDetailContent evaluate',
                );
                return r?.result?.value;
              };
              await waitForDetailContent(evalFn).catch((err) => {
                log(
                  `[browser]   waitForDetailContent failed for ${url}: ${err instanceof Error ? err.message : err}`,
                  'error',
                );
              });
            }
            const value = await withTimeout(
              evaluateIsolated<{ text?: string }>(
                client,
                `(${pageExtractor.toString()})('body', null, true, ${config.maxExtractChars})`,
              ),
              5_000,
              'extract text',
            );
            text = value?.text ?? '';
          };

          try {
            await withTimeout(loadPage(), LOAD_PHASE_TIMEOUT_MS, `load ${url}`);
            await withTimeout(clearChallenge(), CHALLENGE_PHASE_TIMEOUT_MS, `challenge ${url}`);
            await withTimeout(extractPage(), EXTRACT_PHASE_TIMEOUT_MS, `extract ${url}`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            log(`[browser]   forEachPageParallel: failed for ${url}: ${msg}`, 'warn');
            // A phase over budget means the renderer went quiet for good; an
            // unsolved captcha returns inside its budget rather than blowing it.
            if (msg.startsWith('Timeout') && msg.endsWith(url)) tabDead = true;
            if (/WebSocket is not open|readyState 3|Target closed/i.test(msg)) {
              tabDead = true;
              lostTab = true;
              try {
                const targets = await listTargets(host, port);
                const pages = targets.filter((t) => t.type === 'page').map((t) => t.url);
                log(`[browser]   open page targets at failure: ${JSON.stringify(pages)}`, 'warn');
              } catch (err) {
                log(
                  `[browser] CDP.List failed while diagnosing dead socket: ${err instanceof Error ? err.message : String(err)}`,
                  'warn',
                );
              }
            }
          }

          // Unretryable in this tab; the post-loop handler exits the worker.
          if (tabDead) break;

          const signals = await withTimeout(
            readPageSignals(client),
            5_000,
            'read page signals',
          ).catch(() => null);
          const wall = signals && detectBotWall(signals);
          const status = signals?.status ?? 0;
          const retryReason = wall ? null : detectOutage({ status, navigationError });
          if (wall) {
            log(`[browser]   Bot ${wall.kind} on ${url} (${wall.evidence}) — skipping`, 'warn');
            if (wall.kind === 'challenge') await revealChallengeTab(client);
            meta = { title: '', date: '', resolvedUrl: url, botWall: wall.kind, html: '' };
          } else if (retryReason) {
            meta = { title: '', date: '', resolvedUrl: url, retryReason, html: '' };
          } else {
            try {
              const extracted = await withTimeout(
                evaluateIsolated<{ title: string; date: string; resolvedUrl: string }>(
                  client,
                  `(${pageMetaExtractor.toString()})()`,
                ),
                3_000,
                'extract page meta',
              );
              if (extracted) meta = { ...extracted, html: '' };
            } catch (err) {
              log(
                `[browser] forEachPageParallel: meta extraction failed for ${url}: ${err instanceof Error ? err.message : String(err)}`,
                'debug',
              );
            }
            try {
              const html = await withTimeout(
                evaluateIsolated<string>(
                  client,
                  `(${htmlExtractor.toString()})(${config.maxExtractChars * 4})`,
                ),
                5_000,
                'extract html',
              );
              meta.html = html ?? '';
            } catch (err) {
              log(
                `[browser] forEachPageParallel: html extraction failed for ${url}: ${err instanceof Error ? err.message : String(err)}`,
                'debug',
              );
            }
          }

          // A blank page or a challenge may clear on a second load; a block answers the same.
          const retryable = meta.botWall ? meta.botWall === 'challenge' : text.trim().length === 0;
          if (!retryable || attempt === maxAttempts) break;
          log(
            `[browser]   forEachPageParallel: ${url} came back ${meta.botWall ? `a bot ${meta.botWall}` : 'empty'} — retry ${attempt}/${maxAttempts - 1}`,
            'warn',
          );
          await sleep(500 + Math.floor(Math.random() * 500));
        }

        if (tabDead) {
          log(`[browser]   tab unusable — dropping it, ${queue.length} URLs left`, 'warn');
          await deliver(url, '', {
            title: '',
            date: '',
            resolvedUrl: url,
            html: '',
            networkIdleTimedOut,
            retryReason: unreadReason(navigation, lostTab),
          });
          break;
        }

        const cont = await deliver(url, text, { ...meta, networkIdleTimedOut });
        if (cont === false) abort = true;
      }
    } finally {
      await withTimeout(client.close(), 5_000, 'client.close').catch(() => {});
      await withTimeout(CDP.Close({ host, port, id: tabId }), 5_000, 'CDP.Close').catch(() => {});
    }
  }

  // A dropped tab leaves the queue behind it, so the worker takes a fresh one
  // rather than stranding those URLs on the last worker standing.
  async function runWorker(): Promise<void> {
    while (queue.length > 0 && !abort) await runTab();
  }

  // Promise.all abandons the other workers mid-navigation on tabs nothing
  // awaits — the run then hangs on a stuck tab. Stop the pool and wait for it.
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(workers, urls.length) }, () =>
      runWorker().catch((err: unknown) => {
        abort = true;
        throw err;
      }),
    ),
  );
  const failed = results.find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
}

/**
 * Leaves exactly one blank tab, so the browser never runs out and exits. Returns
 * its id, which a caller can adopt as the work tab rather than opening another.
 */
/** Above newBackgroundTab's own worst case (4 connect+create attempts, probe,
 *  fallback). Under it, a healthy-but-slow open trips the race, and withTimeout
 *  does not cancel — so the tab lands anyway and the reset only ever adds. */
const BLANK_TAB_BUDGET_MS = 120_000;

export async function resetTabsAt(host: string, port: number): Promise<string | undefined> {
  const targets = await listTargets(host, port);
  const pages = targets.filter((t) => t.type === 'page');

  let blank: { id: string } | undefined;
  try {
    // First, so the browser is never momentarily tabless and closing.
    blank = await withTimeout(newBackgroundTab(host, port), BLANK_TAB_BUDGET_MS, 'open blank tab');
  } finally {
    // In `finally`: a reset that opens a tab and closes none is how they pile up.
    // With no blank, the oldest page stays back — closing it would exit the browser.
    const closable = blank ? pages : pages.slice(1);
    await Promise.allSettled(
      closable.map((t) =>
        withTimeout(CDP.Close({ host, port, id: t.id as string }), 5_000, 'close tab'),
      ),
    );
  }
  return blank.id;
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

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Covers SPAs that fetch after load, where network idle fires before the panel
 * is populated. A MutationObserver settles it without site-specific selectors.
 */
async function waitForDomStable(
  client: CDP.Client,
  url: string,
  quietMs = 300,
  timeoutMs = 6_000,
): Promise<void> {
  const { Runtime } = client;
  const start = Date.now();
  // Every mutation resets the debounce timer.
  await withTimeout(
    Runtime.evaluate({
      expression: `(function() {
      window.__domStable = false;
      if (window.__domStableObs) { try { window.__domStableObs.disconnect(); } catch(e){} }
      let t = setTimeout(function() { window.__domStable = true; }, ${quietMs});
      const obs = new MutationObserver(function() {
        clearTimeout(t);
        t = setTimeout(function() { window.__domStable = true; obs.disconnect(); }, ${quietMs});
      });
      window.__domStableObs = obs;
      obs.observe(document.body, { childList: true, subtree: true, attributes: false, characterData: false });
    })()`,
      returnByValue: false,
    }),
    EVALUATE_TIMEOUT_MS,
    'domStable observer',
  ).catch(() => {});

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // A renderer stuck in a loop answers no evaluate at all, and this loop
    // cannot re-check its deadline while one await hangs.
    const result = await withTimeout(
      Runtime.evaluate({ expression: 'window.__domStable === true', returnByValue: true }),
      EVALUATE_TIMEOUT_MS,
      'domStable poll',
    ).catch(() => null);
    if (result?.result?.value === true) break;
    await sleep(100);
  }
  log(`[browser]   domStable ${url} (${Date.now() - start}ms)`, 'debug');
}

/**
 * Resolves on `idleMs` idle, `stallMs` without progress, or `hardTimeoutMs`.
 * Tracked by id, so duplicate or out-of-order CDP events cannot drift a counter.
 *
 * Call BEFORE Page.navigate so no events are missed.
 */
function waitForNetworkIdle(
  client: CDP.Client,
  idleMs = 1500,
  stallMs = 5_000,
  hardTimeoutMs = 30_000,
): Promise<{ timedOut: boolean }> {
  const pending = new Set<string>();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  let resolved = false;

  return new Promise<{ timedOut: boolean }>((resolve) => {
    const done = (timedOut: boolean) => {
      if (resolved) return;
      resolved = true;
      cleanup();
      resolve({ timedOut });
    };

    const scheduleIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = pending.size === 0 ? setTimeout(() => done(false), idleMs) : null;
    };

    // Any change to the pending set is forward progress; keep waiting for it
    // up to hardTimeoutMs.
    const resetStallTimer = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        log(
          `[browser] waitForNetworkIdle: stalled ${stallMs}ms with no progress (${pending.size} pending)`,
          'warn',
        );
        done(true);
      }, stallMs);
    };

    // blob: (worker inline scripts) never emits loadingFinished, and
    // chrome-extension: says nothing about the page's own idle state.
    const onRequest = ({
      requestId,
      request,
    }: {
      requestId: string;
      request?: { url?: string };
    }) => {
      const url = request?.url ?? '';
      if (url.startsWith('blob:') || url.startsWith('chrome-extension:')) return;
      pending.add(requestId);
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      resetStallTimer();
    };

    const onFinished = ({ requestId }: { requestId: string }) => {
      if (!pending.delete(requestId)) return;
      resetStallTimer();
      scheduleIdle();
    };

    const hardTimeoutId = setTimeout(() => {
      log(
        `[browser] waitForNetworkIdle: hard timeout after ${hardTimeoutMs}ms (${pending.size} pending)`,
        'error',
      );
      done(true);
    }, hardTimeoutMs);

    const cleanup = () => {
      clearTimeout(hardTimeoutId);
      if (idleTimer) clearTimeout(idleTimer);
      if (stallTimer) clearTimeout(stallTimer);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const em = client as any;
      em.removeListener('Network.requestWillBeSent', onRequest);
      em.removeListener('Network.loadingFinished', onFinished);
      em.removeListener('Network.loadingFailed', onFinished);
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const em = client as any;
    em.on('Network.requestWillBeSent', onRequest);
    em.on('Network.loadingFinished', onFinished);
    em.on('Network.loadingFailed', onFinished);

    resetStallTimer();
    scheduleIdle(); // resolve immediately if already idle
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * A couple of small downward wheel ticks, a tiny correction, jittered timing:
 * the trusted pointer/wheel events every real user produces.
 */
async function warmupScroll(client: CDP.Client, humanInput = config.humanInput): Promise<void> {
  if (!humanInput) return;
  try {
    const down = 180 + Math.floor(Math.random() * 260);
    await humanScroll(client, { deltaY: down, durationMs: 450 });
    await sleep(180 + Math.floor(Math.random() * 220));
    // Roughly 1-in-3 chance of a small upward correction, like rereading.
    if (Math.random() < 0.35) {
      await humanScroll(client, {
        deltaY: -(40 + Math.floor(Math.random() * 80)),
        durationMs: 260,
      });
    }
  } catch (err) {
    log(
      `[browser] warmupScroll failed: ${err instanceof Error ? err.message : String(err)}`,
      'debug',
    );
  }
}

// withTimeout moved to @jobbot/core/utils: anti-bot/ needs the same guard and
// cannot import from here without a cycle.
