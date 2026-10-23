/**
 * The Google sweep paging through one query's results, in a first run and again once the store
 * knows them. Apart from boards.test.ts because its two runs take six minutes (346 s, 2026-10-23).
 */

import { describe, it, expect } from 'vitest';
import { googleSweepDone } from '@postingwatch/core/log-formats';
import { fetchLog, runFetch, useSuite } from './harness.js';
import {
  GOOGLE_RESULT_PAGES,
  GOOGLE_RESULTS,
  googleSearchUrl,
  googleSiteUrl,
  googleStats,
  resetGoogleScenario,
} from './scenarios/google.js';

const suite = useSuite(resetGoogleScenario);

interface SweepDone {
  pages: number;
  newLinks: number;
}

const sweepsDone = () =>
  fetchLog(suite.api.dataDir).filter(
    (l) => l.event === googleSweepDone.event,
  ) as unknown as SweepDone[];

/** The `start` of each lever title-pass page served from `from` on: the query the scenario pages. */
const leverTitleStarts = (from = 0) =>
  googleStats.serps
    .slice(from)
    .filter((s) => s.q.includes('site:lever.co') && s.q.includes('intitle:'))
    .map((s) => s.start);

describe('paging through a query', () => {
  it('reads every page of new results, and on the next run stops after two known pages', async () => {
    const run = () =>
      runFetch(suite.api, [googleSiteUrl(suite.server.url)], {
        GOOGLE_SEARCH_URL: googleSearchUrl(suite.server.url, 'lifts'),
      });

    const first = await run();

    // Each page of results, then the end page Next led to.
    const everyPage = [...GOOGLE_RESULT_PAGES.keys(), GOOGLE_RESULT_PAGES.length].map(
      (i) => i * 10,
    );
    expect(leverTitleStarts()).toEqual(everyPage);
    expect(first.jobs.map((j) => j.title)).toEqual(
      expect.arrayContaining(GOOGLE_RESULTS.map((p) => p.title)),
    );
    // Every posting is new, and so is the list page lever's first page links to.
    expect(sweepsDone()[0].newLinks).toBe(GOOGLE_RESULTS.length + 1);

    const servedBefore = googleStats.serps.length;
    await run();

    expect(leverTitleStarts(servedBefore)).toEqual([0, 10]);
    const [firstSweep, secondSweep] = sweepsDone();
    expect(secondSweep.newLinks).toBe(0);
    expect(firstSweep.pages - secondSweep.pages).toBe(everyPage.length - 2);
  }, 600_000); // Two full sweeps, past the config's 300 s for a test.
});
