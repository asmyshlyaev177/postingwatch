/**
 * The Google sweep on a pool whose first profile answers every query with Google's no-results
 * page, as one did in both runs of 2026-10-23. Apart from boards.test.ts because it takes two minutes.
 */

import { describe, it, expect } from 'vitest';
import { googleSoftBlock, googleSweepDone } from '@postingwatch/core/log-formats';
import { fetchLog, runFetch, useSuite } from './harness.js';
import {
  GOOGLE_RESULTS,
  googleSearchUrl,
  googleSiteUrl,
  googleStats,
  resetGoogleScenario,
} from './scenarios/google.js';

const suite = useSuite(resetGoogleScenario);

describe('a search profile that answers every query with no results', () => {
  it('rotates to the next profile, reads those queries again there, and finishes the sweep', async () => {
    const outcome = await runFetch(suite.api, [googleSiteUrl(suite.server.url)], {
      GOOGLE_SEARCH_URL: googleSearchUrl(suite.server.url, 'soft'),
      SEARCH_PROFILE_COUNT: '2',
    });

    // The precondition: the sweep moved off the first browser launch.
    expect(googleStats.sessions).toBeGreaterThanOrEqual(2);
    const softBlocks = fetchLog(suite.api.dataDir).filter(
      (l) => l.event === googleSoftBlock.event,
    ) as Array<{ level?: string; outcome?: string }>;
    expect(softBlocks[0]).toMatchObject({ level: 'warn', outcome: 'rotated' });
    expect(outcome.events).toContain(googleSweepDone.event);
    expect(outcome.events).not.toContain('scraperSiteBotBlocked');
    expect(outcome.jobs.map((j) => j.title)).toEqual(
      expect.arrayContaining(GOOGLE_RESULTS.map((p) => p.title)),
    );
  });
});
