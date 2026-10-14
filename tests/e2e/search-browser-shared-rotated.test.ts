/**
 * LinkedIn's guest search on the search browser while the Google sweep rotates profiles,
 * in one real run. Apart from the unrotated case because each takes two minutes.
 */

import { describe, it, expect } from 'vitest';
import { useSuite } from './harness.js';
import { GOOGLE_RESULTS, resetGoogleScenario } from './scenarios/google.js';
import { LINKEDIN_POSTINGS } from './scenarios/linkedin.js';
import {
  googleSweptAll,
  isLinkedinTab,
  linkedinReadAll,
  runGoogleBesideLinkedin,
} from './search-browser-shared.js';

const suite = useSuite(resetGoogleScenario);

describe('LinkedIn on the search browser while the Google sweep rotates profiles', () => {
  // A rotation relaunches the browser: it waits for LinkedIn's read rather than killing its tab.
  it('reads both to the end', async () => {
    const { outcome, snapshots } = await runGoogleBesideLinkedin(suite.api, suite.server.url, {
      SEARCH_PROFILE_COUNT: '2',
      SEARCHES_PER_PROFILE: '12',
    });

    // The preconditions: LinkedIn read on the search browser, and the sweep rotated.
    expect(snapshots.some((tabs) => tabs.some(isLinkedinTab))).toBe(true);
    expect(outcome.messages.some((m) => m.includes('search profile rotated mid-run'))).toBe(true);
    expect(linkedinReadAll(outcome, LINKEDIN_POSTINGS.length)).toBe(true);
    expect(googleSweptAll(outcome)).toBe(true);
    expect(outcome.events).not.toContain('scraperSiteBotBlocked');
    expect(outcome.jobs.map((j) => j.title)).toEqual(
      expect.arrayContaining(GOOGLE_RESULTS.map((p) => p.title)),
    );
  });
});
