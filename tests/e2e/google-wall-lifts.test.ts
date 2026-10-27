/**
 * The Google sweep's search browser meeting a /sorry wall that lifts, on its first page.
 * Apart from boards.test.ts because it takes two minutes, and the longest file sets a run's length.
 */

import { describe, it, expect } from 'vitest';
import { canonicalUrl } from '@postingwatch/core/url';
import { runFetch, useSuite } from './harness.js';
import {
  GOOGLE_APPLY_FORM,
  GOOGLE_LIST_PAGE,
  GOOGLE_LIST_POSTINGS,
  GOOGLE_RESULTS,
  googleSearchUrl,
  googleSiteUrl,
  googleStats,
  resetGoogleScenario,
} from './scenarios/google.js';

const suite = useSuite(resetGoogleScenario);

describe('the search browser meeting a /sorry wall on its first page', () => {
  it('waits out a wall that lifts, then sweeps and fetches the results', async () => {
    const outcome = await runFetch(suite.api, [googleSiteUrl(suite.server.url)], {
      GOOGLE_SEARCH_URL: googleSearchUrl(suite.server.url, 'lifts'),
    });

    expect(googleStats.walls).toBe(1);
    // Every result was unwrapped by the search tab: a Node request beside it marks the IP (2026-10-28).
    expect(googleStats.gotoAgents.length).toBeGreaterThan(0);
    expect(googleStats.gotoAgents.filter((agent) => !agent.includes('Chrome/'))).toEqual([]);
    expect(outcome.events).toContain('schedulerDone');
    expect(outcome.events).not.toContain('scraperSiteBotBlocked');
    expect(outcome.jobs.map((j) => j.title)).toEqual(
      expect.arrayContaining(GOOGLE_RESULTS.map((p) => p.title)),
    );
    // The results list the first posting's apply form beside it: the sweep reads it as the posting, so it is never fetched or recorded.
    expect(outcome.jobs.filter((j) => j.url.endsWith(GOOGLE_APPLY_FORM))).toEqual([]);
    // A result that lists postings is read as a listing: its postings arrive, it is never recorded.
    expect(outcome.jobs.map((j) => j.title)).toEqual(
      expect.arrayContaining(GOOGLE_LIST_POSTINGS.map((p) => p.title)),
    );
    expect(outcome.jobs.filter((j) => j.url.endsWith(GOOGLE_LIST_PAGE))).toEqual([]);
    expect(outcome.events).toContain('scraperListPage');
    // On record as read, so the link checks of the next few days skip it.
    expect(await suite.api.json<string[]>('/api/urls')).toContain(
      canonicalUrl(`${suite.server.url}${GOOGLE_LIST_PAGE}`),
    );
  });
});
