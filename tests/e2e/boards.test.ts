/**
 * Boards whose reads broke on real markup and timing, served from hosts that
 * resolve to the fixture server yet still pick the real handler: getHandler
 * matches on the URL, so arc.dev.localhost is arc.dev to it. The site-health
 * report is read the way the dashboard reads it, since that is what flagged them.
 */

import { describe, it, expect } from 'vitest';
import { healthOf, runFetch, useSuite } from './harness.js';
import { ARC_HOST, ARC_POSTINGS } from './scenarios/arc.js';
import {
  INDEED_HOST,
  INDEED_SEARCHES,
  INDEED_WITHOUT_JSON_LD,
  indeedOverlap,
  resetIndeedScenario,
} from './scenarios/indeed.js';
import { googleSearchUrl, googleSiteUrl, resetGoogleScenario } from './scenarios/google.js';

const suite = useSuite(() => {
  resetIndeedScenario();
  resetGoogleScenario();
});

const at = (host: string, pathAndQuery: string) =>
  `http://${host}:${new URL(suite.server.url).port}${pathAndQuery}`;

describe('arc.dev, whose dashboard renders the posting after its shell', () => {
  // 2026-09-23: 31 of 42 postings were read as "Loading..." or the bare nav.
  it('reads every posting rather than the shell it shows first', async () => {
    const outcome = await runFetch(suite.api, [
      at(ARC_HOST, '/dashboard/d/global-remote-jobs/browse'),
    ]);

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
      suite.api,
      [
        at(INDEED_HOST, '/jobs?q=alpha'),
        // Between the two, so the second search starts while the first is loading.
        `${suite.server.url}/generic/jobs`,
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

// The wall that lifts, first page or rotated, is in files of its own: two minutes each.
describe('the search browser meeting a /sorry wall on its first page', () => {
  it('reports the site bot-blocked when the wall never lifts, and still finishes', async () => {
    const outcome = await runFetch(suite.api, [googleSiteUrl(suite.server.url)], {
      GOOGLE_SEARCH_URL: googleSearchUrl(suite.server.url, 'holds'),
    });

    expect(outcome.events).toContain('scraperSiteBotBlocked');
    expect(outcome.events).toContain('schedulerDone');
    expect(outcome.exitCode).toBe(0);
  });
});
