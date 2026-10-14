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

let dataDir: string;
let probe: Probe;
let browser: typeof import('@postingwatch/fetcher/browser');
let sidecar: typeof import('@postingwatch/fetcher/sidecar');

const profile = (n: number) => path.join(dataDir, `search-profile-${n}`);

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-e2e-search-'));
  // Before the import: config is read once, when its module loads.
  Object.assign(process.env, quietEnv(dataDir), {
    SEARCH_PROFILE_COUNT: '2',
    CHROME_USER_DATA_DIR: path.join(dataDir, 'main-profile'),
  });
  [browser, sidecar, probe] = await Promise.all([
    import('@postingwatch/fetcher/browser'),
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
