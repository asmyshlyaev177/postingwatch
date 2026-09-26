/**
 * Boards whose reads broke on real markup and timing, served from hosts that
 * resolve to the fixture server yet still pick the real handler: getHandler
 * matches on the URL, so arc.dev.localhost is arc.dev to it. The site-health
 * report is read the way the dashboard reads it, since that is what flagged them.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createTestServer } from './server.js';
import type { TestServer } from './server.js';
import { healthOf, runFetch, startApi, startSuiteBrowser } from './harness.js';
import type { Api, SuiteBrowser } from './harness.js';
import { ARC_HOST, ARC_POSTINGS } from './scenarios/arc.js';
import {
  INDEED_HOST,
  INDEED_SEARCHES,
  INDEED_WITHOUT_JSON_LD,
  indeedOverlap,
  resetIndeedScenario,
} from './scenarios/indeed.js';
import {
  GOOGLE_RESULTS,
  googleSearchUrl,
  googleSiteUrl,
  googleStats,
  resetGoogleScenario,
} from './scenarios/google.js';

let server: TestServer;
let browser: SuiteBrowser;
let api: Api;

const at = (host: string, pathAndQuery: string) =>
  `http://${host}:${new URL(server.url).port}${pathAndQuery}`;

beforeAll(async () => {
  [server, browser] = await Promise.all([createTestServer(), startSuiteBrowser()]);
}, 120_000);
afterAll(async () => {
  await browser?.stop();
  await server?.close();
});
beforeEach(async () => {
  resetIndeedScenario();
  resetGoogleScenario();
  api = await startApi(browser);
}, 60_000);
afterEach(() => api?.stop());

describe('arc.dev, whose dashboard renders the posting after its shell', () => {
  // 2026-09-23: 31 of 42 postings were read as "Loading..." or the bare nav.
  it('reads every posting rather than the shell it shows first', async () => {
    const outcome = await runFetch(api, [at(ARC_HOST, '/dashboard/d/global-remote-jobs/browse')]);

    expect(outcome.jobs.map((j) => j.title).sort()).toEqual(
      ARC_POSTINGS.map((p) => p.title).sort(),
    );
    const health = healthOf(outcome, ARC_HOST);
    expect(health.unloaded).toBe(0);
    expect(health.unparsed).toBe(0);
  });
});

describe('Indeed, whose searches all share the path /jobs', () => {
  // 2026-09-23: a second search adopted the first one's tab, both read the same
  // results, and the other search's postings were never fetched.
  it('reads each search in its own tab, and the description off the current markup', async () => {
    const outcome = await runFetch(
      api,
      [
        at(INDEED_HOST, '/jobs?q=alpha'),
        // Between the two, so the second search starts while the first is loading.
        `${server.url}/generic/jobs`,
        at(INDEED_HOST, '/jobs?q=beta'),
      ],
      { SCRAPE_WORKERS: '2' },
    );

    // Without the overlap this test proves nothing, so it is checked first.
    expect(indeedOverlap.releasedBy).toBe('beta');
    const titles = outcome.jobs.map((j) => j.title ?? '');
    for (const p of [...INDEED_SEARCHES.alpha, ...INDEED_SEARCHES.beta]) {
      expect(
        titles.some((t) => t.startsWith(p.title)),
        `${p.title} missing from ${titles}`,
      ).toBe(true);
    }
    // One of the four ships no JSON-LD, so a zero here covers the selector too.
    expect([...INDEED_SEARCHES.beta].map((p) => p.id)).toContain(INDEED_WITHOUT_JSON_LD);
    const health = healthOf(outcome, INDEED_HOST);
    expect(health.unloaded).toBe(0);
    expect(health.unparsed).toBe(0);
  });
});

describe('the search browser meeting a /sorry wall on its first page', () => {
  it('waits out a wall that lifts, then sweeps and fetches the results', async () => {
    const outcome = await runFetch(api, [googleSiteUrl(server.url)], {
      GOOGLE_SEARCH_URL: googleSearchUrl(server.url, 'lifts'),
    });

    expect(googleStats.walls).toBe(1);
    expect(outcome.events).toContain('schedulerDone');
    expect(outcome.events).not.toContain('scraperSiteBotBlocked');
    expect(outcome.jobs.map((j) => j.title)).toEqual(
      expect.arrayContaining(GOOGLE_RESULTS.map((p) => p.title)),
    );
  });

  // Each rotation launches a fresh profile, whose first query met the wall on
  // most runs; the sweep's own check handles it rather than the first-load path.
  it('waits out the wall again on the first page of a rotated profile', async () => {
    const outcome = await runFetch(api, [googleSiteUrl(server.url)], {
      GOOGLE_SEARCH_URL: googleSearchUrl(server.url, 'lifts'),
      SEARCH_PROFILE_COUNT: '2',
      SEARCHES_PER_PROFILE: '12',
    });

    // Rotations are jittered and each relaunch starts without the wall's session
    // cookie, so the walls are counted, not fixed: one per launch.
    expect(googleStats.walls).toBeGreaterThanOrEqual(2);
    // Every wall after the first-load one was the sweep's own to wait out.
    const cleared = outcome.messages.filter((m) => /\[google\]\s+bot wall cleared/.test(m));
    expect(cleared).toHaveLength(googleStats.walls - 1);
    expect(outcome.events).not.toContain('scraperSiteBotBlocked');
    expect(outcome.jobs.map((j) => j.title)).toEqual(
      expect.arrayContaining(GOOGLE_RESULTS.map((p) => p.title)),
    );
  });

  it('reports the site bot-blocked when the wall never lifts, and still finishes', async () => {
    const outcome = await runFetch(api, [googleSiteUrl(server.url)], {
      GOOGLE_SEARCH_URL: googleSearchUrl(server.url, 'holds'),
    });

    expect(outcome.events).toContain('scraperSiteBotBlocked');
    expect(outcome.events).toContain('schedulerDone');
    expect(outcome.exitCode).toBe(0);
  });
});
