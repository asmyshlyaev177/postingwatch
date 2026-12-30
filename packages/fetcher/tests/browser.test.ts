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
  // connectCdp fetches the protocol description once; these fake clients ignore it.
  CDP.Protocol = () => Promise.resolve({ domains: [] });
  CDP.Version = () =>
    Promise.resolve({ webSocketDebuggerUrl: 'ws://127.0.0.1/devtools/browser/B1' });
  return { default: CDP };
});

// Before config loads, so the window records the placement reads are this file's own.
await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'postingwatch-browser-'));
});

type Area = { device: string; x: number; y: number; width: number; height: number };

// Every monitor, and the one showing the terminal PostingWatch runs in, as the Windows or macOS lookup
// would report them.
const screenLookup = vi.hoisted(() => ({
  layout: null as null | { terminal: Area | null; screens: Area[] },
  calls: [] as [number, string][],
}));
vi.mock('#src/terminal-monitor.js', () => ({
  findScreenLayout: vi.fn((pid: number, platform: string) => {
    screenLookup.calls.push([pid, platform]);
    return Promise.resolve(screenLookup.layout);
  }),
}));

import { closeTabKeepingBrowser, newBackgroundTab, resetTabsAt } from '#src/tab.js';
import { waitForBrowserClose } from '#src/cdp-endpoint.js';
import {
  readSavedWindowCenter,
  pointInMonitor,
  resolveSearchWindowPlan,
  resolveWindowPlan,
  getDefaultPlacement,
  pickPlacement,
  readSavedWindow,
  getWindowFile,
  getWindowArgs,
  getStartupArg,
  BROWSER_WINDOW_CLASS,
  SEARCH_WINDOW_CLASS,
} from '#src/window-placement.js';
import { config } from '@postingwatch/core/config';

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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-prof-'));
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-prof-'));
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
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-plan-'));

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

// A 1440x900 laptop screen with a 1920x1080 monitor to its right, below the menu bar, as macOS lists them.
const LAPTOP: Area = { device: 'Built-in Retina Display', x: 0, y: 25, width: 1440, height: 875 };
const MONITOR: Area = { device: 'DELL U2723QE', x: 1440, y: 25, width: 1920, height: 1055 };
const LEFT_HALF = { x: 1440, y: 25, width: 960, height: 1055 };
const RIGHT_HALF = { x: 2400, y: 25, width: 960, height: 1055 };

describe('resolveWindowPlan', () => {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-plan-'));

  afterEach(() => {
    screenLookup.layout = null;
    screenLookup.calls.length = 0;
    for (const profile of ['main', 'search'] as const) {
      fs.rmSync(getWindowFile(profile), { force: true });
    }
  });

  it.each(['win32', 'darwin'] as const)(
    'opens the two browsers side by side on the monitor showing the terminal PostingWatch runs in (%s)',
    async (platform) => {
      screenLookup.layout = { terminal: MONITOR, screens: [LAPTOP, MONITOR] };

      expect(await resolveWindowPlan('main', profileDir, platform)).toEqual({
        useX11: false,
        seed: LEFT_HALF,
      });
      expect(await resolveWindowPlan('search', profileDir, platform)).toEqual({
        useX11: false,
        seed: RIGHT_HALF,
      });
      // The fetcher's own console has no window when the API starts it; its parent's is the terminal.
      expect(screenLookup.calls).toEqual([
        [process.ppid, platform],
        [process.ppid, platform],
      ]);
    },
  );

  it.each(['win32', 'darwin'] as const)(
    'reopens a browser where the user left it, on the terminal monitor or not (%s)',
    async (platform) => {
      screenLookup.layout = { terminal: MONITOR, screens: [LAPTOP, MONITOR] };
      const leftOnLaptop = { x: 100, y: 40, width: 1200, height: 800 };
      fs.writeFileSync(getWindowFile('search'), JSON.stringify(leftOnLaptop));

      expect((await resolveWindowPlan('search', profileDir, platform)).seed).toEqual(leftOnLaptop);
      expect((await resolveWindowPlan('main', profileDir, platform)).seed).toEqual(LEFT_HALF);
    },
  );

  it.each(['win32', 'darwin'] as const)(
    'leaves the browser where SeleniumBase puts it when no window shows that terminal (%s)',
    async (platform) => {
      screenLookup.layout = { terminal: null, screens: [LAPTOP] };

      expect(await resolveWindowPlan('main', profileDir, platform)).toEqual({
        useX11: false,
        seed: null,
      });
    },
  );

  it('looks for no terminal on Linux, where only the search browser is ever pinned', async () => {
    screenLookup.layout = { terminal: MONITOR, screens: [MONITOR] };

    expect(await resolveWindowPlan('main', profileDir, 'linux')).toEqual({
      useX11: false,
      seed: null,
    });
    expect(screenLookup.calls).toEqual([]);
  });
});

describe('getDefaultPlacement', () => {
  it('gives each browser half of a 1920 px screen, the main browser the left one', () => {
    expect(getDefaultPlacement(MONITOR, 'main')).toEqual(LEFT_HALF);
    expect(getDefaultPlacement(MONITOR, 'search')).toEqual(RIGHT_HALF);
  });

  it('overlaps the two on a narrower screen rather than make either narrower than 960 px', () => {
    expect(getDefaultPlacement(LAPTOP, 'main')).toEqual({ x: 0, y: 25, width: 960, height: 875 });
    expect(getDefaultPlacement(LAPTOP, 'search')).toEqual({
      x: 480,
      y: 25,
      width: 960,
      height: 875,
    });
  });

  it('gives both the whole width of a screen narrower than that', () => {
    const narrow = { ...LAPTOP, width: 800 };

    for (const profile of ['main', 'search'] as const) {
      expect(getDefaultPlacement(narrow, profile)).toEqual({
        x: 0,
        y: 25,
        width: 800,
        height: 875,
      });
    }
  });
});

describe('pickPlacement', () => {
  const layout = { terminal: MONITOR, screens: [LAPTOP, MONITOR] };

  it('keeps the bounds the user left, on whichever screen they are', () => {
    const onLaptop = { x: 100, y: 40, width: 1200, height: 800 };
    const onMonitor = { x: 2000, y: 300, width: 1000, height: 700 };

    expect(pickPlacement(layout, onLaptop, 'main')).toEqual(onLaptop);
    expect(pickPlacement(layout, onMonitor, 'main')).toEqual(onMonitor);
  });

  it('starts over beside the other browser once the screen they were on is unplugged', () => {
    const onUnplugged = { x: 3500, y: 100, width: 1200, height: 800 };

    expect(pickPlacement(layout, onUnplugged, 'search')).toEqual(RIGHT_HALF);
  });

  it('is null with nothing saved and no terminal window to go by', () => {
    expect(pickPlacement({ terminal: null, screens: [LAPTOP] }, null, 'main')).toBeNull();
  });
});

describe('readSavedWindow', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-window-'));
  const record = (value: string): string => {
    const file = path.join(dir, 'window-main.json');
    fs.writeFileSync(file, value);
    return file;
  };

  it('reads the bounds the sidecar recorded, left of or above the primary screen too', () => {
    const bounds = { x: -1920, y: -200, width: 1200, height: 800 };

    expect(readSavedWindow(record(JSON.stringify(bounds)))).toEqual(bounds);
  });

  it('is null before the first run and for a record it cannot place a window by', () => {
    expect(readSavedWindow(path.join(dir, 'never-written.json'))).toBeNull();
    const records = [
      '{"x": 0, "y": 25, "wid',
      '{"x": 0, "y": 25}',
      '{"x": 0.5, "y": 25, "width": 960, "height": 775}',
    ];
    for (const value of records) expect(readSavedWindow(record(value))).toBeNull();
    expect(readSavedWindow(record('{"x": 0, "y": 25, "width": 0, "height": 775}'))).toBeNull();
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

  it('retries a failed open rather than opening a foreground tab', async () => {
    // CDP.New is the fallback and it always opens in the foreground, which
    // raises the user's window mid-run.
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

describe('closeTabKeepingBrowser', () => {
  const closed = () => cdpClose.mock.calls.map((c) => (c[0] as { id: string }).id);

  afterEach(() => {
    createTarget.mockReset();
    cdpClose.mockClear();
  });

  // Two sweeps share the search browser: one finishing must not close the other's tab.
  it('closes only its own tab while another page holds the browser open', async () => {
    cdpList.mockResolvedValue([
      { id: 'MINE', type: 'page' },
      { id: 'OTHER', type: 'page' },
    ]);

    await closeTabKeepingBrowser('127.0.0.1', 9222, 'MINE');

    expect(closed()).toEqual(['MINE']);
    expect(createTarget).not.toHaveBeenCalled();
  });

  it('leaves a blank behind before closing the last page, which would exit the browser', async () => {
    cdpList.mockResolvedValue([
      { id: 'MINE', type: 'page' },
      { id: 'W', type: 'service_worker' },
    ]);
    createTarget.mockResolvedValue({ targetId: 'BLANK' });

    await closeTabKeepingBrowser('127.0.0.1', 9222, 'MINE');

    expect(createTarget).toHaveBeenCalledTimes(1);
    expect(closed()).toEqual(['MINE']);
  });
});

describe('waitForBrowserClose', () => {
  it('returns once the endpoint stops answering, polling until then', async () => {
    cdpList
      .mockClear()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('ECONNREFUSED'));

    await waitForBrowserClose('127.0.0.1', 9222, 1);

    expect(cdpList).toHaveBeenCalledTimes(3);
  });
});
