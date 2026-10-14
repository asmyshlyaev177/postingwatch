import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { DetailMeta } from '#src/detail-pool.js';

vi.mock('#src/detail-pool.js', async (importActual) => ({
  ...(await importActual<typeof import('#src/detail-pool.js')>()),
  forEachPageParallel: vi.fn(),
}));
vi.mock('#src/client.js', () => ({
  recheckCandidates: vi.fn(),
  recordRecheck: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@postingwatch/core/debug', () => ({
  log: vi.fn(),
  logEvent: vi.fn(),
  withSite: vi.fn(<T>(_site: string, fn: () => T) => fn()),
}));

import * as api from '#src/client.js';
import * as pool from '#src/detail-pool.js';
import { recheckClosures } from '#src/recheck.js';

const forEachPageParallel = vi.mocked(pool.forEachPageParallel);
const recheckCandidates = vi.mocked(api.recheckCandidates);
const recordRecheck = vi.mocked(api.recordRecheck);

const VIEW = 'https://www.linkedin.com/jobs/view/';
const page = (status: string) =>
  `<html><body><h1>Frontend Engineer</h1><p>${status}</p><div>Build dashboards in React.</div></body></html>`;
const CLOSED = page('No longer accepting applications');
const OPEN = page('12 applicants');

type Served = Partial<Pick<DetailMeta, 'html' | 'resolvedUrl' | 'botWall' | 'retryReason'>>;

/** The browser's read of each URL; one not listed comes back empty, as a throttled guest sees it. */
const readAt: number[] = [];

function servePages(pages: Record<string, Served>) {
  forEachPageParallel.mockImplementation(async (urls, _options, callback) => {
    for (const url of urls) {
      readAt.push(Date.now());
      const served = pages[url] ?? {};
      const html = served.html ?? '';
      const meta: DetailMeta = {
        title: '',
        date: '',
        resolvedUrl: served.resolvedUrl ?? url,
        html,
        botWall: served.botWall,
        retryReason: served.retryReason,
      };
      if ((await callback(url, html.replace(/<[^>]+>/g, ' ').trim(), meta)) === false) return;
    }
  });
}

const candidates = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: i + 1, url: `${VIEW}${i + 1}/` }));

/** The pass pauses between pages, so the clock is run forward while it works. */
const runPass = async () => {
  const pass = recheckClosures();
  await vi.runAllTimersAsync();
  return pass;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  readAt.length = 0;
  // Every random draw at its midpoint: 2.5 s between pages, 7.5 s after a wall.
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const OPEN_PAGE = { html: OPEN };
const WALL = { html: OPEN, resolvedUrl: 'https://www.linkedin.com/' };
const pagesOf = (served: Served[]) =>
  Object.fromEntries(served.map((page, i) => [`${VIEW}${i + 1}/`, page]));
const gaps = () => readAt.slice(1).map((t, i) => t - readAt[i]);

describe('the second look', () => {
  it('records closed and open for the postings the API names', async () => {
    recheckCandidates.mockResolvedValue(candidates(2));
    servePages({ [`${VIEW}1/`]: { html: CLOSED }, [`${VIEW}2/`]: { html: OPEN } });
    expect(await runPass()).toEqual({ looked: 2, closed: 1 });
    expect(recheckCandidates).toHaveBeenCalledWith('www.linkedin.com');
    expect(recordRecheck.mock.calls).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  // Plain HTTP met the guest wall on its first or second page on nearly every run of 2026-10-13/14.
  it('reads in the browser, one tab, as the run reads LinkedIn postings', async () => {
    recheckCandidates.mockResolvedValue(candidates(2));
    servePages({});
    await runPass();
    const [urls, options] = forEachPageParallel.mock.calls[0];
    expect(urls).toEqual([`${VIEW}1/`, `${VIEW}2/`]);
    expect(options.workers).toBe(1);
    // An un-wiped guest session gets fingerprinted across requests.
    expect(options.profile.clearSessionBeforeFetch).toBe(true);
  });

  // A wall is one rate-limited page that clears on the next request (2026-10-14).
  it.each<[string, Served]>([
    ['an empty page', {}],
    ['the sign-in wall', { html: OPEN, resolvedUrl: 'https://www.linkedin.com/authwall?x=1' }],
    ['the homepage', { html: OPEN, resolvedUrl: 'https://www.linkedin.com/' }],
    ['a bot challenge', { html: OPEN, botWall: 'challenge' }],
    ['a page the tab could not read', { html: OPEN, retryReason: 'tab lost' }],
  ])('skips %s and reads on, leaving it for the next run', async (_name, wall) => {
    recheckCandidates.mockResolvedValue(candidates(3));
    servePages(pagesOf([OPEN_PAGE, wall, OPEN_PAGE]));
    expect(await runPass()).toEqual({ looked: 2, closed: 0 });
    expect(recordRecheck.mock.calls).toEqual([
      [1, false],
      [3, false],
    ]);
  });

  it('stops after three walls in a row, leaving the rest for the next run', async () => {
    recheckCandidates.mockResolvedValue(candidates(6));
    servePages(pagesOf([OPEN_PAGE, WALL, WALL, WALL, OPEN_PAGE, OPEN_PAGE]));
    expect(await runPass()).toEqual({ looked: 1, closed: 0 });
    expect(readAt).toHaveLength(4);
  });

  it('counts only walls in a row: a page read in between starts the count again', async () => {
    recheckCandidates.mockResolvedValue(candidates(6));
    servePages(pagesOf([WALL, WALL, OPEN_PAGE, WALL, WALL, OPEN_PAGE]));
    expect(await runPass()).toEqual({ looked: 2, closed: 0 });
    expect(readAt).toHaveLength(6);
  });

  // No pause: 3 walled in 136 pages. Two to three seconds apart: none in 60.
  it('waits two to three seconds between pages, and longer after a wall', async () => {
    recheckCandidates.mockResolvedValue(candidates(4));
    servePages(pagesOf([OPEN_PAGE, WALL, OPEN_PAGE, OPEN_PAGE]));
    await runPass();
    expect(gaps()).toEqual([2500, 7500, 2500]);
  });

  it('reads sixty a run at most, and opens no tab when there is nothing', async () => {
    recheckCandidates.mockResolvedValue(candidates(70));
    servePages(Object.fromEntries(candidates(70).map((c) => [c.url, { html: OPEN }])));
    expect(await runPass()).toEqual({ looked: 60, closed: 0 });

    forEachPageParallel.mockClear();
    recheckCandidates.mockResolvedValue([]);
    expect(await runPass()).toEqual({ looked: 0, closed: 0 });
    expect(forEachPageParallel).not.toHaveBeenCalled();
  });
});
