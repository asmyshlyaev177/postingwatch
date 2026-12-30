import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Set before cdp-endpoint.js is imported: config reads it once, and the endpoint
// record is written into this dir rather than the real profile.
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-cdp-'));
process.env.CHROME_USER_DATA_DIR = profileDir;
// The window records too.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-cdp-data-'));
// The search profile too, one of it, and nothing to attach to: the live settings rotate seven.
const searchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-cdp-search-'));
process.env.SEARCH_USER_DATA_DIR = searchDir;
process.env.SEARCH_PROFILE_COUNT = '1';
process.env.SEARCH_CDP_URL = 'http://127.0.0.1:1';
// Off whatever the live settings say: on, config moves the profile dirs above under data/container-profiles.
process.env.BROWSER_CONTAINER = 'off';

// resolveCdpEndpoint launches a real browser through the sidecar, so the
// sidecar and the /json/list probe are stubbed; only the resolve is under test.
const LIVE = { host: '127.0.0.1', port: 56031 };

// Ports answering /json/list right now. The browser SeleniumBase launched binds
// one of its own choosing, never the configured 9222.
const listening = new Set<number>();
// New at each launch of a real browser.
let browserId = 'first';
const launches: Array<{
  userDataDir?: string;
  binary?: string | null;
  host?: string;
  port?: number;
  args?: string[];
  windowFile?: string;
}> = [];

vi.mock('chrome-remote-interface', () => {
  const CDP = () => Promise.resolve({ close: async () => {} });
  CDP.List = vi.fn(({ port }: { port: number }) => {
    if (!listening.has(port)) return Promise.reject(new Error(`connect ECONNREFUSED :${port}`));
    return Promise.resolve([]);
  });
  CDP.Version = vi.fn(({ port }: { port: number }) =>
    Promise.resolve({
      webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/${browserId}`,
    }),
  );
  CDP.New = vi.fn();
  CDP.Close = vi.fn();
  return { default: CDP };
});

// The binary this machine has; null is a machine with no browser PostingWatch can find.
const lookup = vi.hoisted(() => ({ binary: '/usr/bin/brave-browser' as string | null }));
const findBrowserBinary = vi.hoisted(() => vi.fn());
vi.mock('#src/browser-binary.js', () => ({
  findBrowserBinary: findBrowserBinary.mockImplementation(() => lookup.binary),
  getNoBrowserMessage: () => 'no browser',
}));

const CONTAINER_GPU_ARGS = ['--use-angle=gl-egl', '--ignore-gpu-blocklist'];
const container = vi.hoisted(() => ({ isOn: false }));
vi.mock('#src/browser-container.js', () => ({
  CONTAINER_BRAVE_BINARY: '/usr/bin/brave-browser-in-container',
  isContainerMode: () => container.isOn,
  toContainerPath: (hostPath: string) => `/inside${hostPath}`,
  getContainerBrowserArgs: () => CONTAINER_GPU_ARGS,
}));

type Area = { device: string; x: number; y: number; width: number; height: number };

// Every monitor and the one showing the terminal PostingWatch runs in, as the Windows or macOS lookup
// reports them; null is a lookup that failed.
const screens = vi.hoisted(() => ({
  layout: null as null | { terminal: Area | null; screens: Area[] },
}));
vi.mock('#src/terminal-monitor.js', () => ({
  findScreenLayout: vi.fn(() => Promise.resolve(screens.layout)),
}));

vi.mock('#src/sidecar.js', () => ({
  launchBrowser: vi.fn((req: { userDataDir?: string; host?: string; port?: number }) => {
    launches.push({ ...req });
    // Attaching returns the endpoint asked for; a fresh launch binds its own.
    if (req.host && req.port) return Promise.resolve({ host: req.host, port: req.port });
    listening.add(LIVE.port);
    return Promise.resolve({ ...LIVE });
  }),
  closeBrowser: vi.fn().mockResolvedValue(undefined),
}));

const { resolveCdpEndpoint, resolveSearchCdpEndpoint, clearCdpEndpointCache } =
  await import('#src/cdp-endpoint.js');
const { config } = await import('@postingwatch/core/config');

beforeEach(() => {
  listening.clear();
  launches.length = 0;
  fs.rmSync(path.join(profileDir, '.postingwatch-cdp'), { force: true });
  clearCdpEndpointCache();
  screens.layout = null;
  fs.rmSync(path.join(config.dataDir, 'window-main.json'), { force: true });
});

afterAll(() => {
  fs.rmSync(profileDir, { recursive: true, force: true });
  fs.rmSync(searchDir, { recursive: true, force: true });
});

// Google's sweep and LinkedIn's search start together; each launching would race for the profile.
describe('the search browser asked for by two sites at once', () => {
  it('is launched once and shared', async () => {
    const [a, b] = await Promise.all([resolveSearchCdpEndpoint(), resolveSearchCdpEndpoint()]);
    expect(a).toEqual(b);
    expect(launches.filter((l) => l.userDataDir === searchDir)).toHaveLength(1);
  });
});

describe('resolveCdpEndpoint after the cache is invalidated', () => {
  it('re-attaches to the browser still answering instead of launching over it', async () => {
    const first = await resolveCdpEndpoint();
    expect(first).toEqual(LIVE);
    expect(launches).toHaveLength(1);

    // What a dead tab socket does: scrapeSite drops the cached endpoint even
    // though the browser itself is fine and still holds its profile dir.
    clearCdpEndpointCache();
    const second = await resolveCdpEndpoint();

    expect(second).toEqual(LIVE);
    // The bug: it asked for a fresh launch on a profile the live browser holds,
    // which Chrome refuses and the sidecar waits on forever.
    expect(launches[1]).toMatchObject(LIVE);
  });

  // Podman's machine publishes ten ports, so the next browser to open takes the one just freed.
  it('launches instead of taking over another browser on the port its own had', async () => {
    await resolveCdpEndpoint();
    clearCdpEndpointCache();
    browserId = 'another';

    await resolveCdpEndpoint();

    expect(launches[1]?.host).toBeUndefined();
  });

  it('launches when nothing is answering any more', async () => {
    await resolveCdpEndpoint();
    clearCdpEndpointCache();
    listening.clear();

    await resolveCdpEndpoint();

    expect(launches[1]?.host).toBeUndefined();
  });
});

describe('CHROME_CDP_URL', () => {
  // The launch error itself says to point it at a browser you started, which is the way out on a
  // machine where the lookup finds none; the check for a binary came first and threw regardless.
  it('is attached to on a machine where no browser binary is found', async () => {
    const url = new URL(config.chromeCdpUrl);
    const configured = { host: url.hostname, port: Number(url.port) || 9222 };
    listening.add(configured.port);
    lookup.binary = null;
    try {
      expect(await resolveCdpEndpoint()).toEqual(configured);
      expect(launches[0]).toMatchObject(configured);
    } finally {
      lookup.binary = '/usr/bin/brave-browser';
    }
  });
});

describe.each(['win32', 'darwin'] as const)('a main-browser launch on %s', (target) => {
  const platform = process.platform;
  beforeEach(() => Object.defineProperty(process, 'platform', { value: target }));
  afterEach(() => Object.defineProperty(process, 'platform', { value: platform }));

  const primary: Area = { device: '\\\\.\\DISPLAY1', x: 0, y: 0, width: 1280, height: 1040 };
  const second: Area = { device: '\\\\.\\DISPLAY2', x: 1280, y: 0, width: 1920, height: 1040 };

  // SeleniumBase passes --window-position=20,54 of its own, which is always the primary monitor.
  it('opens on the left half of the monitor showing the terminal PostingWatch runs in', async () => {
    screens.layout = { terminal: second, screens: [primary, second] };

    await resolveCdpEndpoint();

    expect(launches[0]?.args).toEqual(
      expect.arrayContaining(['--window-position=1280,0', '--window-size=960,1040']),
    );
    // The sidecar records the window there for the next launch.
    expect(launches[0]?.windowFile).toBe(path.join(config.dataDir, 'window-main.json'));
  });

  it('reopens where the user left it, on another monitor than the terminal', async () => {
    screens.layout = { terminal: second, screens: [primary, second] };
    const left = { x: 40, y: 60, width: 1100, height: 900 };
    fs.writeFileSync(path.join(config.dataDir, 'window-main.json'), JSON.stringify(left));

    await resolveCdpEndpoint();

    expect(launches[0]?.args).toEqual(
      expect.arrayContaining(['--window-position=40,60', '--window-size=1100,900']),
    );
  });

  it('passes no position when no window shows that terminal', async () => {
    await resolveCdpEndpoint();

    expect(launches[0]?.args?.some((arg) => arg.startsWith('--window-'))).toBe(false);
  });
});

// The container's openbox maximizes every postingwatch-* window on its one screen, and its Brave is
// the image's own, so nothing about this desktop's monitors or binary applies.
describe('a main-browser launch in the browser container', () => {
  const platform = process.platform;
  beforeEach(() => {
    container.isOn = true;
    findBrowserBinary.mockClear();
    Object.defineProperty(process, 'platform', { value: 'win32' });
    screens.layout = {
      terminal: { device: 'D1', x: 0, y: 0, width: 1280, height: 1040 },
      screens: [{ device: 'D1', x: 0, y: 0, width: 1280, height: 1040 }],
    };
  });
  afterEach(() => {
    container.isOn = false;
    Object.defineProperty(process, 'platform', { value: platform });
  });

  it("runs the container's Brave on its GPU, with no placement and no window record", async () => {
    await resolveCdpEndpoint();

    const launch = launches[0]!;
    expect(launch.binary).toBe('/usr/bin/brave-browser-in-container');
    expect(findBrowserBinary).not.toHaveBeenCalled();
    expect(launch.windowFile).toBeUndefined();
    expect(launch.args?.some((arg) => arg.startsWith('--window-'))).toBe(false);
    const angle = launch.args!.indexOf('--use-gl=angle');
    expect(launch.args!.slice(angle - CONTAINER_GPU_ARGS.length, angle)).toEqual(
      CONTAINER_GPU_ARGS,
    );
    expect(launch.args?.at(-1)).toBe('about:blank');
  });

  // On Windows a path here names no file there, and its profile folder stays empty.
  it('gives it the profile and the extensions at their paths inside, and records its port here', async () => {
    fs.rmSync(profileDir, { recursive: true, force: true });

    await resolveCdpEndpoint();

    const launch = launches[0]!;
    expect(launch.userDataDir).toBe(`/inside${profileDir}`);
    const loaded = launch.args?.find((arg) => arg.startsWith('--load-extension=')) ?? '';
    for (const extension of loaded.slice('--load-extension='.length).split(','))
      expect(extension).toMatch(/^\/inside\//);
    // The next run finds the browser through this record.
    clearCdpEndpointCache();
    await resolveCdpEndpoint();
    expect(launches[1]).toMatchObject(LIVE);
  });
});
