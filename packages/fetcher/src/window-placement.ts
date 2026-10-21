/**
 * Where each browser window opens. Linux pins the search window through a
 * compositor rule or XWayland; Windows and macOS are placed by PostingWatch itself.
 * The reasons, and what was measured to fail, are in CLAUDE.md.
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { parseXrandrMonitors, type Monitor } from '@postingwatch/core/monitors';
import { findScreenLayout, type ScreenLayout, type WorkArea } from './terminal-monitor.js';

/** Names the browser the sidecar keeps alive, not a profile directory. */
export type BrowserProfile = 'main' | 'search';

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
export const SEARCH_WINDOW_CLASS = 'postingwatch-search';

// The main browser's class, for the same reason: a session-restore tool can
// then leave every PostingWatch browser out by class instead of reopening it at login.
export const BROWSER_WINDOW_CLASS = 'postingwatch-browser';

export interface WindowPlan {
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
      `[browser] Hyprland owns window placement — pin the search window (class ${SEARCH_WINDOW_CLASS}) ` +
        `with a window.open_early hook; see packages/fetcher/src/CLAUDE.md`,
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

/** Windows and macOS have no compositor rule to place a window, so PostingWatch places both browsers. */
export const isPlacedByPostingWatch = (platform: NodeJS.Platform): boolean =>
  platform === 'win32' || platform === 'darwin';

/** One file per browser, not per profile, so a rotation's next search profile opens where the user
 *  left the last one. The sidecar writes it while the browser runs. */
export const getWindowFile = (profile: BrowserProfile): string =>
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
export function getDefaultPlacement(area: WorkArea, profile: BrowserProfile): WindowBounds {
  const width = Math.min(area.width, Math.max(Math.ceil(area.width / 2), MIN_WINDOW_WIDTH));
  const x = profile === 'main' ? area.x : area.x + area.width - width;
  return { x, y: area.y, width, height: area.height };
}

/** Where the user left the window while that is still on a screen, else beside the other browser on
 *  the screen of PostingWatch's terminal. A screen since unplugged would leave the window out of sight. */
export function pickPlacement(
  layout: ScreenLayout,
  saved: WindowBounds | null,
  profile: BrowserProfile,
): WindowBounds | null {
  const center = saved && { x: saved.x + saved.width / 2, y: saved.y + saved.height / 2 };
  if (center && layout.screens.some((screen) => pointInMonitor(center, screen))) return saved;
  return layout.terminal && getDefaultPlacement(layout.terminal, profile);
}

/** Windows and macOS: where the user left each browser, or side by side on the terminal's monitor,
 *  found from the parent, as the fetcher's own console has no window. Linux pins the search one. */
export async function resolveWindowPlan(
  profile: BrowserProfile,
  profileDir: string,
  platform: NodeJS.Platform = process.platform,
): Promise<WindowPlan> {
  if (isPlacedByPostingWatch(platform)) {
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
  profile: BrowserProfile,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === 'darwin' && profile === 'search' ? '--no-startup-window' : 'about:blank';
}
