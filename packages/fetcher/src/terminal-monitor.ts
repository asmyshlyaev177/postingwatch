import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { log } from '@postingwatch/core/debug';
import { repoRoot } from '@postingwatch/core/paths';
import { POWERSHELL } from '@postingwatch/core/windows-programs';

/** A monitor's work area, what the taskbar or the menu bar and Dock leave free, with the top-left
 *  origin Chromium's window flags take: pixels on Windows, points on macOS. */
const workAreaSchema = z.object({
  device: z.string(),
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type WorkArea = z.infer<typeof workAreaSchema>;

const screenLayoutSchema = z.object({
  /** The screen showing PostingWatch's terminal; null when no window shows it. */
  terminal: workAreaSchema.nullable(),
  screens: z.array(workAreaSchema),
});
export type ScreenLayout = z.infer<typeof screenLayoutSchema>;

const rectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
type Rect = z.infer<typeof rectSchema>;

const windowListSchema = z.object({
  screens: z.array(z.object({ name: z.string(), frame: rectSchema, visible: rectSchema })),
  windows: z.array(
    rectSchema.extend({ pid: z.number().int(), layer: z.number().int(), alpha: z.number() }),
  ),
  /** Terminal.app's window that runs PostingWatch, top-left origin; null in any other terminal. */
  terminal: rectSchema.nullable(),
});
export type WindowList = z.infer<typeof windowListSchema>;

interface Ancestor {
  pid: number;
  /** `ttys000`, or `??` for a process with no terminal, such as the fetcher the API starts. */
  tty: string;
  command: string;
}

const TERMINAL_APP = '/Terminal.app/Contents/MacOS/Terminal';

// From the repo root, not this module's folder, which is dist/ once bundled.
const HELPER_DIR = path.join(repoRoot, 'packages', 'fetcher', 'src');
const CONSOLE_HELPER = path.join(HELPER_DIR, 'console-monitor.ps1');
const WINDOW_LIST_HELPER = path.join(HELPER_DIR, 'window-list.jxa');
// PowerShell's start plus the compile of its C# took about 1 s on the Windows 11 VM, and osascript
// 0.13 s on the macOS 15 VM (2026-10-06). A busy Terminal could hold an Apple event for 2 minutes.
const HELPER_TIMEOUT_MS = 15_000;
const execFileAsync = promisify(execFile);

/** The Windows helper's one JSON line, or null when it is no layout. */
export function parseScreenLayout(stdout: string): ScreenLayout | null {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return null;
  }
  const parsed = screenLayoutSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** `pid` and its ancestors, nearest first, from `ps -A -o pid=,ppid=,tty=,comm=`. launchd (pid 1)
 *  ends the chain, and so does a pid that is not listed. */
export function getAncestors(pid: number, psOutput: string): Ancestor[] {
  const rows = new Map<number, { ppid: number; tty: string; command: string }>();
  for (const line of psOutput.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
    if (m) rows.set(Number(m[1]), { ppid: Number(m[2]), tty: m[3] ?? '', command: m[4] ?? '' });
  }
  const chain: Ancestor[] = [];
  let p = pid;
  let row = rows.get(p);
  while (row && p > 1 && !chain.some((a) => a.pid === p)) {
    chain.push({ pid: p, tty: row.tty, command: row.command });
    p = row.ppid;
    row = rows.get(p);
  }
  return chain;
}

/** The tty to look up in Terminal.app, only when PostingWatch runs there: asking about another app's
 *  windows would make macOS prompt for Automation permission, while Terminal may script itself. */
export function getTerminalAppTty(ancestors: Ancestor[]): string | null {
  if (!ancestors.some((a) => a.command.endsWith(TERMINAL_APP))) return null;
  const tty = ancestors.find((a) => a.tty !== '??')?.tty;
  return tty ? `/dev/${tty}` : null;
}

const getOverlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

function findFrontWindow(ancestors: number[], windows: WindowList['windows']): Rect | undefined {
  for (const pid of ancestors) {
    // Layer 0 holds app windows; the menu bar, the Dock and overlays sit above it.
    const front = windows.find(
      (w) => w.pid === pid && w.layer === 0 && w.alpha > 0 && w.width > 0 && w.height > 0,
    );
    if (front) return front;
  }
  return undefined;
}

type Screen = WindowList['screens'][number];

// Cocoa counts y up from the primary screen's bottom edge; CoreGraphics and Chromium count down from its top.
const flip = (r: Rect, primaryHeight: number): Rect => ({
  ...r,
  y: primaryHeight - r.y - r.height,
});

function toWorkArea(screen: Screen, primaryHeight: number): WorkArea {
  const { x, y, width, height } = flip(screen.visible, primaryHeight);
  return {
    device: screen.name,
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

/** Terminal.app names the window that runs PostingWatch. Any other terminal is the nearest ancestor with a
 *  window, and as nothing says which of its windows runs PostingWatch, its front one stands in. */
export function pickTerminalWorkArea(ancestors: number[], list: WindowList): WorkArea | null {
  const primaryHeight = list.screens[0]?.frame.height;
  const terminal = list.terminal ?? findFrontWindow(ancestors, list.windows);
  if (!terminal || primaryHeight === undefined) return null;
  let best: { screen: Screen; overlap: number } | undefined;
  for (const screen of list.screens) {
    const overlap = getOverlap(flip(screen.frame, primaryHeight), terminal);
    if (overlap > (best?.overlap ?? 0)) best = { screen, overlap };
  }
  return best ? toWorkArea(best.screen, primaryHeight) : null;
}

/** Every screen's work area, with the top-left origin of the primary screen. */
export function getScreenWorkAreas(list: WindowList): WorkArea[] {
  const primaryHeight = list.screens[0]?.frame.height ?? 0;
  return list.screens.map((screen) => toWorkArea(screen, primaryHeight));
}

async function findConsoleLayout(pid: number): Promise<ScreenLayout | null> {
  const helperArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
  const { stdout } = await execFileAsync(
    POWERSHELL,
    [...helperArgs, '-File', CONSOLE_HELPER, '-ProcessId', String(pid)],
    { windowsHide: true, timeout: HELPER_TIMEOUT_MS },
  );
  return parseScreenLayout(stdout);
}

async function findMacLayout(pid: number): Promise<ScreenLayout> {
  const ps = await execFileAsync('/bin/ps', ['-A', '-o', 'pid=,ppid=,tty=,comm=']);
  const ancestors = getAncestors(pid, ps.stdout);
  const tty = getTerminalAppTty(ancestors);
  const helper = await execFileAsync(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', WINDOW_LIST_HELPER, ...(tty ? [tty] : [])],
    { timeout: HELPER_TIMEOUT_MS },
  );
  const list = windowListSchema.parse(JSON.parse(helper.stdout));
  return {
    terminal: pickTerminalWorkArea(
      ancestors.map((a) => a.pid),
      list,
    ),
    screens: getScreenWorkAreas(list),
  };
}

const FINDERS: Partial<Record<NodeJS.Platform, (pid: number) => Promise<ScreenLayout | null>>> = {
  win32: findConsoleLayout,
  darwin: findMacLayout,
};

/** Windows and macOS: every screen's work area, and that of the one showing the terminal that
 *  process `pid` runs in. */
export async function findScreenLayout(
  pid: number,
  platform: NodeJS.Platform = process.platform,
): Promise<ScreenLayout | null> {
  const find = FINDERS[platform];
  if (!find) return null;
  try {
    const layout = await find(pid);
    if (!layout?.terminal) log(`[browser] no window shows the terminal of pid ${pid}`, 'debug');
    return layout;
  } catch (err) {
    log(
      `[browser] could not list the screens: ${err instanceof Error ? err.message : String(err)}`,
      'warn',
    );
    return null;
  }
}
