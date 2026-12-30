/**
 * The search browser's tabs across a profile rotation: the real sidecar launch
 * on scratch profiles, driven through extractPageContent with a handler that
 * only rotates, which is the path the Google sweep takes. No fetch runs.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { SiteHandler } from '@postingwatch/fetcher/handlers/types';
import {
  listenOnFreePort,
  openTabs,
  quietEnv,
  removeProfileOnceClosed,
  removeStoppedDir,
  waitFor,
} from './harness.js';

// Chrome writes a navigation into the session file a few seconds after it
// happens; a profile stopped sooner would have nothing to restore.
const SESSION_SAVE_MS = 3000;

// Restored tabs appeared within 0.1 s of the launch in the 2026-09-24 logs.
const RESTORE_WINDOW_MS = 3000;

interface Probe {
  url: (pathname: string) => string;
  loads: (pathname: string) => number;
  close: () => Promise<void>;
}

/** Counts the loads of each page: a tab restored from the last session loads its page again. */
async function startProbe(): Promise<Probe> {
  const loads = new Map<string, number>();
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://probe');
    loads.set(pathname, (loads.get(pathname) ?? 0) + 1);
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<title>${pathname}</title>`);
  });
  const base = await listenOnFreePort(server);
  return {
    url: (pathname) => `${base}${pathname}`,
    loads: (pathname) => loads.get(pathname) ?? 0,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The Google sweep reduced to one move onto the other profile of the pool. */
function rotatingSweep(hooks: {
  beforeRotation?: () => Promise<void>;
  afterRotation?: () => Promise<void>;
}): SiteHandler {
  return {
    name: 'rotating-sweep',
    useSearchBrowser: true,
    listSource: {
      kind: 'interactive',
      extract: async (ctx) => {
        await hooks.beforeRotation?.();
        await ctx.rotateSearchProfile!();
        await hooks.afterRotation?.();
        return [];
      },
    },
  };
}

/** A site that reads its page's title, with a hook between landing and reading. */
function readingPage(beforeRead: () => Promise<void>): SiteHandler {
  return {
    name: 'reading-page',
    useSearchBrowser: true,
    listSource: {
      kind: 'interactive',
      extract: async (ctx) => {
        await beforeRead();
        return [String(await ctx.evaluate('document.title'))];
      },
    },
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

let dataDir: string;
let probe: Probe;
let browser: typeof import('@postingwatch/fetcher/browser');
let endpoint: typeof import('@postingwatch/fetcher/cdp-endpoint');
let sidecar: typeof import('@postingwatch/fetcher/sidecar');

const profile = (n: number) => path.join(dataDir, `search-profile-${n}`);

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-e2e-search-'));
  // Before the import: config is read once, when its module loads.
  Object.assign(process.env, quietEnv(dataDir), {
    SEARCH_PROFILE_COUNT: '2',
    CHROME_USER_DATA_DIR: path.join(dataDir, 'main-profile'),
  });
  [browser, endpoint, sidecar, probe] = await Promise.all([
    import('@postingwatch/fetcher/browser'),
    import('@postingwatch/fetcher/cdp-endpoint'),
    import('@postingwatch/fetcher/sidecar'),
    startProbe(),
  ]);
});

afterAll(async () => {
  await sidecar?.shutdownSidecar();
  await probe?.close();
  for (const n of [1, 2]) await removeProfileOnceClosed(profile(n));
  removeStoppedDir(dataDir);
});

describe('a search profile the sweep rotates back onto', () => {
  // 2026-09-24: every relaunch brought back the tabs the profile held when it
  // was last stopped, two more per mid-run use (eight on one profile), and each
  // restored results page sent its Google query again.
  it('starts with one blank tab and loads nothing from its last session', async () => {
    // The first profile lands on a page and is rotated away from with it open,
    // as a mid-run rotation leaves a profile holding its last results page.
    await browser.extractPageContent(
      probe.url('/left-open'),
      'body',
      1300,
      rotatingSweep({ beforeRotation: () => sleep(SESSION_SAVE_MS) }),
    );
    expect(probe.loads('/left-open')).toBe(1);
    expect(fs.existsSync(path.join(profile(2), '.postingwatch-cdp'))).toBe(true);

    let relaunchedTabs: string[] = [];
    await browser.extractPageContent(
      probe.url('/next-sweep'),
      'body',
      1300,
      rotatingSweep({
        afterRotation: async () => {
          await sleep(RESTORE_WINDOW_MS);
          relaunchedTabs = await openTabs(profile(1));
        },
      }),
    );

    // The launch's own blank tab and the sweep's work tab.
    expect(relaunchedTabs).toEqual(['about:blank', 'about:blank']);
    expect(probe.loads('/left-open')).toBe(1);
  });
});

// From 2026-10-14 LinkedIn's guest search shares this browser with the Google sweep,
// and both run in one fetch: three sites are read at a time.
describe('two sites reading on the search browser at once', () => {
  const read = (pathname: string, beforeRead: () => Promise<void>) =>
    browser.extractPageContent(probe.url(pathname), 'body', 1300, readingPage(beforeRead));

  // A page that reset the browser's tabs as it opened would close the other's.
  it('each keeps its tab, and the browser is left with one blank tab', async () => {
    const secondReading = deferred();
    const first = read('/first', () => secondReading.promise);
    // Opened only once the first is on its page, so it lands mid-read.
    await sleep(3000);
    const second = read('/second', async () => secondReading.resolve());

    const [a, b] = await Promise.all([first, second]);
    expect(a.links).toEqual(['/first']);
    expect(b.links).toEqual(['/second']);
    // Brave answers a close before the tab leaves its list: 11 of 100 were still in it (2026-12-29).
    const tabs = await waitFor(
      () => openTabs(endpoint.getSearchProfileDir()),
      (open) => open.length === 1,
      5_000,
    );
    expect(tabs).toEqual(['about:blank']);
  });

  // A rotation relaunches the browser, which killed the other site's tab mid-read.
  it('lets a page still reading finish before a rotation relaunches the browser', async () => {
    const order: string[] = [];
    const readerIn = deferred();
    const reader = read('/still-reading', async () => {
      readerIn.resolve();
      await sleep(3000);
      order.push('reader read');
    });
    const sweep = browser.extractPageContent(
      probe.url('/sweep'),
      'body',
      1300,
      rotatingSweep({
        beforeRotation: () => readerIn.promise,
        afterRotation: async () => void order.push('rotated'),
      }),
    );

    const [readOut] = await Promise.all([reader, sweep]);
    expect(readOut.links).toEqual(['/still-reading']);
    expect(order).toEqual(['reader read', 'rotated']);
  });
});
