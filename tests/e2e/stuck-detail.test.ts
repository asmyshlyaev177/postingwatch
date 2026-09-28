/**
 * Detail pages that start loading and never finish, against the real pipeline as in
 * e2e.test.ts. Apart from it because the run waits out the stuck tab for two minutes.
 */

import { describe, it, expect } from 'vitest';
import { JOBS } from './fixture-app/src/fixtures.js';
import { runFetch, useSuite } from './harness.js';

const suite = useSuite();

/** The generic board always runs first, as the healthy site beside each scenario. */
const fetchWith = (extraSites: string[] = [], env: Record<string, string> = {}) =>
  runFetch(suite.api, [`${suite.server.url}/generic/jobs`, ...extraSites], env);

describe('detail pages that start loading and never finish', () => {
  // The reported hang: one LinkedIn posting left a tab loading, its worker
  // never returned, and the run sat there — no digest, no wall report, the
  // browser still up on that one tab. schedulerDone is the line it never
  // reached; the healthy site's postings prove the rest of the run survived.
  it('finishes the run instead of waiting on the stuck tab', async () => {
    const { exitCode, events, jobs, output } = await fetchWith([
      `${suite.server.url}/scenarios/hanging`,
    ]);
    expect(events, `Run never finished:\n${output}`).toContain('schedulerDone');
    expect(exitCode).toBe(0);
    expect(jobs.map((j) => j.title)).toEqual(expect.arrayContaining(JOBS.map((j) => j.title)));
  }, 300_000);
});
