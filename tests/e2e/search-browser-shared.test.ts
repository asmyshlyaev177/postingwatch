/**
 * LinkedIn's guest search on the search browser beside the Google sweep, in one real run.
 * Apart from the rotated case because each takes two minutes, behind the Google wall.
 */

import { describe, it, expect } from 'vitest';
import { healthOf, useSuite } from './harness.js';
import { GOOGLE_RESULTS, resetGoogleScenario } from './scenarios/google.js';
import { LINKEDIN_HOST, LINKEDIN_POSTINGS } from './scenarios/linkedin.js';
import {
  isGoogleTab,
  isLinkedinTab,
  googleSweptAll,
  linkedinReadAll,
  runGoogleBesideLinkedin,
} from './search-browser-shared.js';

const suite = useSuite(resetGoogleScenario);

describe('LinkedIn and the Google sweep sharing the search browser', () => {
  // Each list page used to reset the search browser's tabs as it opened, closing the other's.
  it('reads both to the end, side by side', async () => {
    const { outcome, snapshots } = await runGoogleBesideLinkedin(suite.api, suite.server.url);

    // The precondition: both were open in the search browser at one moment.
    expect(snapshots.some((tabs) => tabs.some(isLinkedinTab) && tabs.some(isGoogleTab))).toBe(
      true,
    );
    expect(linkedinReadAll(outcome, LINKEDIN_POSTINGS.length)).toBe(true);
    expect(googleSweptAll(outcome)).toBe(true);
    expect(healthOf(outcome, LINKEDIN_HOST).problems).toEqual([]);
    expect(outcome.events).not.toContain('scraperSiteBotBlocked');
    expect(outcome.jobs.map((j) => j.title)).toEqual(
      expect.arrayContaining(GOOGLE_RESULTS.map((p) => p.title)),
    );
  });
});
