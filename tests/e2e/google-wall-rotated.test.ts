/**
 * The Google sweep meeting the /sorry wall again on the first page of a rotated profile.
 * Apart from boards.test.ts because it takes two minutes, and the longest file sets a run's length.
 */

import { describe, it, expect } from 'vitest';
import { runFetch, useSuite } from './harness.js';
import {
  GOOGLE_RESULTS,
  googleSearchUrl,
  googleSiteUrl,
  googleStats,
  resetGoogleScenario,
} from './scenarios/google.js';

const suite = useSuite(resetGoogleScenario);

describe('the search browser meeting a /sorry wall on its first page', () => {
  // Each rotation launches a fresh profile, whose first query met the wall on
  // most runs; the sweep's own check handles it rather than the first-load path.
  it('waits out the wall again on the first page of a rotated profile', async () => {
    const outcome = await runFetch(suite.api, [googleSiteUrl(suite.server.url)], {
      GOOGLE_SEARCH_URL: googleSearchUrl(suite.server.url, 'lifts'),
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
});
