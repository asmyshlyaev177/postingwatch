import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('#src/http-page.js', () => ({ fetchPageHttp: vi.fn() }));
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
import * as httpPage from '#src/http-page.js';
import { recheckClosures } from '#src/recheck.js';

const fetchPageHttp = vi.mocked(httpPage.fetchPageHttp);
const recheckCandidates = vi.mocked(api.recheckCandidates);
const recordRecheck = vi.mocked(api.recordRecheck);

const VIEW = 'https://www.linkedin.com/jobs/view/';
const page = (status: string) =>
  `<html><body><h1>Frontend Engineer</h1><p>${status}</p><div>Build dashboards in React.</div></body></html>`;
const CLOSED = page('No longer accepting applications');
const OPEN = page('12 applicants');

/** Serve each URL's guest page; one not listed comes back empty, as a throttled guest sees it. */
function servePages(pages: Record<string, { html?: string; resolvedUrl?: string }>) {
  fetchPageHttp.mockImplementation(async (url) => {
    const served = pages[url] ?? {};
    const html = served.html ?? '';
    return {
      html,
      text: html.replace(/<[^>]+>/g, ' ').trim(),
      resolvedUrl: served.resolvedUrl ?? url,
      status: 200,
      title: '',
    };
  });
}

const candidates = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: i + 1, url: `${VIEW}${i + 1}/` }));

/** The pass sleeps between pages, so the clock is run forward while it works. */
const runPass = async () => {
  const pass = recheckClosures();
  await vi.runAllTimersAsync();
  return pass;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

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

  it('stops at an empty page or the sign-in wall, leaving the rest for the next run', async () => {
    recheckCandidates.mockResolvedValue(candidates(3));
    servePages({ [`${VIEW}1/`]: { html: OPEN } });
    expect(await runPass()).toEqual({ looked: 1, closed: 0 });
    expect(recordRecheck).toHaveBeenCalledTimes(1);

    recordRecheck.mockClear();
    servePages({
      [`${VIEW}1/`]: { html: OPEN, resolvedUrl: 'https://www.linkedin.com/authwall?x=1' },
    });
    expect(await runPass()).toEqual({ looked: 0, closed: 0 });
    expect(recordRecheck).not.toHaveBeenCalled();
  });

  it('reads sixty a run at most, three seconds apart, and none when there is nothing', async () => {
    recheckCandidates.mockResolvedValue(candidates(70));
    servePages(Object.fromEntries(candidates(70).map((c) => [c.url, { html: OPEN }])));
    const started = Date.now();
    expect(await runPass()).toEqual({ looked: 60, closed: 0 });
    expect(Date.now() - started).toBe(59 * 3000);

    fetchPageHttp.mockClear();
    recheckCandidates.mockResolvedValue([]);
    expect(await runPass()).toEqual({ looked: 0, closed: 0 });
    expect(fetchPageHttp).not.toHaveBeenCalled();
  });
});
