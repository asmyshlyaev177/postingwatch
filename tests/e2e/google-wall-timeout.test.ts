/**
 * The Google sweep on a pool whose first profile meets a /sorry wall that never lifts.
 * Apart from boards.test.ts because it takes two minutes.
 */

import { describe, it, expect } from 'vitest';
import { googleSweepDone, googleWallRotated } from '@postingwatch/core/log-formats';
import { runFetch, useSuite } from './harness.js';
import {
  GOOGLE_RESULTS,
  googleSearchUrl,
  googleSiteUrl,
  googleStats,
  resetGoogleScenario,
} from './scenarios/google.js';

const suite = useSuite(resetGoogleScenario);

describe('a /sorry wall that outlasts the timeout on one profile of a pool', () => {
  it('rotates to the next profile and reads the results there', async () => {
    const outcome = await runFetch(suite.api, [googleSiteUrl(suite.server.url)], {
      GOOGLE_SEARCH_URL: googleSearchUrl(suite.server.url, 'holds-first'),
      SEARCH_PROFILE_COUNT: '2',
      // The first load and the sweep each wait the held wall out before giving up on it.
      BOT_MANUAL_TIMEOUT_MS: '3000',
    });

    // The preconditions: the first launch was walled, and another launch took over.
    expect(googleStats.walls).toBeGreaterThan(0);
    expect(googleStats.sessions).toBeGreaterThanOrEqual(2);
    expect(outcome.events).toContain(googleWallRotated.event);
    expect(outcome.events).toContain(googleSweepDone.event);
    expect(outcome.jobs.map((j) => j.title)).toEqual(
      expect.arrayContaining(GOOGLE_RESULTS.map((p) => p.title)),
    );
  });
});
