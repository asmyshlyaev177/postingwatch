import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const createTarget = vi.fn();
const cdpNew = vi.fn();
const closeClient = vi.fn().mockResolvedValue(undefined);
const cdpList = vi.fn().mockResolvedValue([]);
const cdpClose = vi.fn().mockResolvedValue(undefined);
vi.mock('chrome-remote-interface', () => {
  const CDP = () => Promise.resolve({ Target: { createTarget }, close: closeClient });
  CDP.New = (...args: unknown[]) => cdpNew(...args);
  CDP.List = (...args: unknown[]) => cdpList(...args);
  CDP.Close = (...args: unknown[]) => cdpClose(...args);
  return { default: CDP };
});

// The monitor showing the terminal jobbot runs in, as the Windows or macOS lookup would report it.
const terminalLookup = vi.hoisted(() => ({
  area: null as null | { device: string; x: number; y: number; width: number; height: number },
  calls: [] as [number, string][],
}));
vi.mock('#src/terminal-monitor.js', () => ({
  findTerminalWorkArea: vi.fn((pid: number, platform: string) => {
    terminalLookup.calls.push([pid, platform]);
    return Promise.resolve(terminalLookup.area);
  }),
}));

import {
  newBackgroundTab,
  resetTabsAt,
  parseXrandrMonitors,
  readSavedWindowCenter,
  pointInMonitor,
  resolveSearchWindowPlan,
  resolveWindowPlan,
  getWindowArgs,
  getStartupArg,
  BROWSER_WINDOW_CLASS,
  SEARCH_WINDOW_CLASS,
} from '#src/browser.js';
import { config } from '@jobbot/core/config';

// Real `xrandr --listmonitors` output from a 3-monitor Wayland/XWayland setup.
const XRANDR = `Monitors: 3
 0: +*eDP-1 1920/344x1080/194+1920+188  eDP-1
 1: +DP-9 1920/527x1080/296+3840+0  DP-9
 2: +HDMI-A-1 1920/597x1080/336+0+367  HDMI-A-1`;

describe('parseXrandrMonitors', () => {
  const monitors = parseXrandrMonitors(XRANDR);

  it('parses every monitor line with geometry and connector name', () => {
    expect(monitors).toHaveLength(3);
    expect(monitors.map((m) => m.name)).toEqual(['eDP-1', 'DP-9', 'HDMI-A-1']);
  });

  it('extracts width/height and the +X+Y screen offset (physical mm ignored)', () => {
    const hdmi = monitors.find((m) => m.name === 'HDMI-A-1')!;
    expect(hdmi).toMatchObject({ index: 2, x: 0, y: 367, width: 1920, height: 1080 });
    const dp = monitors.find((m) => m.name === 'DP-9')!;
    expect(dp).toMatchObject({ index: 1, x: 3840, y: 0 });
    // The primary (starred) monitor's `*` must not leak into the name.
    const edp = monitors.find((m) => m.name === 'eDP-1')!;
    expect(edp).toMatchObject({ index: 0, x: 1920, y: 188 });
  });

  it('ignores the header and any malformed lines', () => {
    expect(parseXrandrMonitors('Monitors: 0')).toEqual([]);
    expect(parseXrandrMonitors('garbage\n\n')).toEqual([]);
  });
});

describe('pointInMonitor', () => {
  const hdmi = { index: 2, name: 'HDMI-A-1', x: 0, y: 367, width: 1920, height: 1080 };
  const edp = { index: 0, name: 'eDP-1', x: 1920, y: 188, width: 1920, height: 1080 };

  it('detects which monitor a window center falls on', () => {
    expect(pointInMonitor({ x: 959, y: 885 }, hdmi)).toBe(true); // profile-1 center
    expect(pointInMonitor({ x: 959, y: 885 }, edp)).toBe(false);
    expect(pointInMonitor({ x: 2880, y: 700 }, edp)).toBe(true); // on the laptop panel
  });

  it('treats the far edges as exclusive/inclusive like a half-open rect', () => {
    expect(pointInMonitor({ x: 0, y: 367 }, hdmi)).toBe(true); // top-left corner in
    expect(pointInMonitor({ x: 1920, y: 900 }, hdmi)).toBe(false); // right edge out
  });
});

describe('readSavedWindowCenter', () => {
  const writePrefs = (placement: unknown): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-prof-'));
    fs.mkdirSync(path.join(dir, 'Default'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'Default', 'Preferences'),
      JSON.stringify({ browser: { window_placement: placement } }),
    );
    return dir;
  };

  it('returns the center of the saved window_placement rect', () => {
    // Real values from data/google-profile-1.
    const dir = writePrefs({ left: 6, top: 357, right: 1913, bottom: 1413 });
    expect(readSavedWindowCenter(dir)).toEqual({ x: 960, y: 885 });
  });

  it('returns null when the profile has never run (no Preferences)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-prof-'));
    expect(readSavedWindowCenter(dir)).toBeNull();
  });

  it('returns null when placement is missing or malformed', () => {
    expect(readSavedWindowCenter(writePrefs(undefined))).toBeNull();
    expect(readSavedWindowCenter(writePrefs({ left: 1, top: 2 }))).toBeNull(); // no right/bottom
  });
});

describe('resolveSearchWindowPlan', () => {
  const env = { ...process.env };
  const cfg = { monitor: config.searchMonitor, position: config.searchWindowPosition };
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-plan-'));

  afterEach(() => {
    process.env = { ...env };
    config.searchMonitor = cfg.monitor;
    config.searchWindowPosition = cfg.position;
  });

  it('seeds nothing and stays off XWayland under Hyprland, which places the window itself', () => {
    // Hyprland tiles a new window onto the FOCUSED monitor and ignores both
    // --window-position and Chromium's saved bounds, so a seeded position was
    // dead weight; a rule on SEARCH_WINDOW_CLASS places it instead. XWayland
    // would undo that — its activation request bypasses the rule's focus policy
    // and pulls the foreground a few seconds after the window maps.
    process.env.HYPRLAND_INSTANCE_SIGNATURE = 'abc123_1700000000';
    process.env.DISPLAY = ':0';
    config.searchMonitor = 'HDMI-A-1';

    expect(resolveSearchWindowPlan(profileDir)).toEqual({ useX11: false, seed: null });
  });

  it('stays off X11 when no monitor or position is configured', () => {
    process.env.HYPRLAND_INSTANCE_SIGNATURE = 'abc123_1700000000';
    config.searchMonitor = '';
    config.searchWindowPosition = '';

    expect(resolveSearchWindowPlan(profileDir)).toEqual({ useX11: false, seed: null });
  });

  it('cannot pin without an X server, Hyprland or not', () => {
    delete process.env.DISPLAY;
    delete process.env.HYPRLAND_INSTANCE_SIGNATURE;
    config.searchMonitor = 'HDMI-A-1';

    expect(resolveSearchWindowPlan(profileDir)).toEqual({ useX11: false, seed: null });
  });

  it('names a class a compositor rule can match on', () => {
    expect(SEARCH_WINDOW_CLASS).toMatch(/^[a-z][a-z0-9-]+$/);
  });

  it('gives the main browser a class of its own too', () => {
    expect(BROWSER_WINDOW_CLASS).toMatch(/^[a-z][a-z0-9-]+$/);
    expect(BROWSER_WINDOW_CLASS).not.toBe(SEARCH_WINDOW_CLASS);
  });
});

describe('resolveWindowPlan', () => {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-plan-'));
  const terminalMonitor = { device: 'DELL U2723QE', x: 1280, y: 0, width: 1280, height: 752 };

  afterEach(() => {
    terminalLookup.area = null;
    terminalLookup.calls.length = 0;
  });

  it.each(['win32', 'darwin'] as const)(
    'opens both browsers on the monitor showing the terminal jobbot runs in (%s)',
    async (platform) => {
      terminalLookup.area = terminalMonitor;

      for (const profile of ['main', 'search'] as const) {
        expect(await resolveWindowPlan(profile, profileDir, platform)).toEqual({
          useX11: false,
          seed: { x: 1280, y: 0, width: 1280, height: 752 },
        });
      }
      // The fetcher's own console has no window when the API starts it; its parent's is the terminal.
      expect(terminalLookup.calls).toEqual([
        [process.ppid, platform],
        [process.ppid, platform],
      ]);
    },
  );

  it.each(['win32', 'darwin'] as const)(
    'leaves the browser where SeleniumBase puts it when no window shows that terminal (%s)',
    async (platform) => {
      expect(await resolveWindowPlan('main', profileDir, platform)).toEqual({
        useX11: false,
        seed: null,
      });
    },
  );

  it('looks for no terminal on Linux, where only the search browser is ever pinned', async () => {
    terminalLookup.area = terminalMonitor;

    expect(await resolveWindowPlan('main', profileDir, 'linux')).toEqual({
      useX11: false,
      seed: null,
    });
    expect(terminalLookup.calls).toEqual([]);
  });
});

describe('getWindowArgs', () => {
  const seed = { x: 1280, y: 0, width: 1280, height: 752 };

  it('places a Windows window by flags alone, since Windows lets an app position its own', () => {
    expect(getWindowArgs({ useX11: false, seed }, {}, 'win32')).toEqual([
      '--window-position=1280,0',
      '--window-size=1280,752',
    ]);
  });

  it('pins a Linux window through XWayland, since native Wayland ignores the position', () => {
    const env = { WAYLAND_DISPLAY: 'wayland-1', DISPLAY: ':0' };
    expect(getWindowArgs({ useX11: true, seed }, env, 'linux')).toEqual([
      '--ozone-platform=x11',
      '--window-position=1280,0',
      '--window-size=1280,752',
    ]);
  });

  it('runs an unpinned Linux window on the session it finds', () => {
    const plan = { useX11: false, seed: null };
    expect(getWindowArgs(plan, { WAYLAND_DISPLAY: 'wayland-1' }, 'linux')).toEqual([
      '--ozone-platform=wayland',
    ]);
    expect(getWindowArgs(plan, { DISPLAY: ':0' }, 'linux')).toEqual(['--ozone-platform=x11']);
  });

  it('passes no Linux display flags on Windows or macOS, even with DISPLAY set', () => {
    for (const platform of ['win32', 'darwin'] as const) {
      expect(getWindowArgs({ useX11: false, seed: null }, { DISPLAY: ':0' }, platform)).toEqual([]);
    }
  });
});

describe('getStartupArg', () => {
  it('starts the macOS search browser with no window, for the sidecar to open one behind', () => {
    expect(getStartupArg('search', 'darwin')).toBe('--no-startup-window');
  });

  // The main browser's window comes once a run, and `pnpm start-browser` wants it in front.
  it('opens a blank page in every other browser', () => {
    expect(getStartupArg('main', 'darwin')).toBe('about:blank');
    for (const platform of ['win32', 'linux'] as const) {
      for (const profile of ['main', 'search'] as const) {
        expect(getStartupArg(profile, platform)).toBe('about:blank');
      }
    }
  });
});

describe('newBackgroundTab', () => {
  afterEach(() => {
    createTarget.mockReset();
    cdpNew.mockReset();
  });

  it('retries a transient browser-level 500 rather than opening a foreground tab', async () => {
    // CDP.New is the fallback and it always opens in the foreground, which
    // raises the user's window mid-run. The 500 is transient under load.
    createTarget
      .mockRejectedValueOnce(new Error('Unexpected server response: 500'))
      .mockResolvedValue({ targetId: 'T9' });

    await expect(newBackgroundTab('127.0.0.1', 9222)).resolves.toEqual({ id: 'T9' });

    expect(createTarget).toHaveBeenCalledWith({ url: 'about:blank', background: true });
    expect(cdpNew).not.toHaveBeenCalled();
  });

  it('still falls back once the retries are spent, because a tab is needed', async () => {
    createTarget.mockRejectedValue(new Error('Unexpected server response: 500'));
    cdpNew.mockResolvedValue({ id: 'F1' });

    await expect(newBackgroundTab('127.0.0.1', 9222)).resolves.toEqual({ id: 'F1' });

    expect(createTarget).toHaveBeenCalledTimes(4);
  });
});

describe('resetTabsAt', () => {
  const pages = [
    { id: 'A', type: 'page' },
    { id: 'B', type: 'page' },
    { id: 'C', type: 'page' },
    { id: 'W', type: 'service_worker' },
  ];
  const closed = () => cdpClose.mock.calls.map((c) => (c[0] as { id: string }).id);

  afterEach(() => {
    createTarget.mockReset();
    cdpNew.mockReset();
    cdpClose.mockClear();
  });

  it('closes every page once a blank stands in for them', async () => {
    cdpList.mockResolvedValue(pages);
    createTarget.mockResolvedValue({ targetId: 'BLANK' });

    await expect(resetTabsAt('127.0.0.1', 9222)).resolves.toBe('BLANK');

    expect(closed().sort()).toEqual(['A', 'B', 'C']);
  });

  // The leak: the close used to sit after the open, so a failed open closed
  // nothing while withTimeout let the tab land anyway — every reset only added.
  it('still closes the rest when the blank tab cannot be opened', async () => {
    cdpList.mockResolvedValue(pages);
    createTarget.mockRejectedValue(new Error('500'));
    cdpNew.mockRejectedValue(new Error('no'));

    await expect(resetTabsAt('127.0.0.1', 9222)).rejects.toThrow();

    // One page stays: closing the last would exit the browser.
    expect(closed().sort()).toEqual(['B', 'C']);
  });
});
