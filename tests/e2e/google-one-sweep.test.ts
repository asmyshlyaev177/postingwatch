/**
 * Two Google job-site lines in one run. Apart from boards.test.ts because a sweep takes two minutes.
 */

import { describe, it, expect } from 'vitest';
import { googleSweepDone, scraperChecking } from '@postingwatch/core/log-formats';
import { fetchLog, runFetch, useSuite } from './harness.js';
import { googleSearchUrl, googleSiteUrl, resetGoogleScenario } from './scenarios/google.js';

const suite = useSuite(resetGoogleScenario);

describe('two Google lines in one run', () => {
  it('sweeps once, from the first line, and warns of the line it dropped', async () => {
    const kept = googleSiteUrl(suite.server.url);
    const dropped = googleSiteUrl(suite.server.url, 'frontend');

    const outcome = await runFetch(suite.api, [kept, dropped], {
      GOOGLE_SEARCH_URL: googleSearchUrl(suite.server.url, 'lifts'),
    });

    const lines = fetchLog(suite.api.dataDir) as Array<{
      event?: string;
      level?: string;
      url?: string;
      msg?: string;
    }>;
    expect(lines.filter((l) => l.event === scraperChecking.event).map((l) => l.url)).toEqual([
      kept,
    ]);
    expect(outcome.events.filter((e) => e === googleSweepDone.event)).toHaveLength(1);
    expect(lines.filter((l) => l.level === 'warn' && l.msg?.includes(dropped))).toHaveLength(1);
  });
});
