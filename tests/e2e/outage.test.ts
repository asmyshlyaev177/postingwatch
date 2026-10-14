/**
 * Postings met during a temporary outage, against the real pipeline. Apart from the
 * pitfalls because the silent posting waits out the navigation bound.
 */

import { describe, it, expect } from 'vitest';
import type { Job } from '@postingwatch/api/contract';
import { runFetch, useSuite } from './harness.js';
import { OUTAGE_POSTINGS, UNRESOLVABLE_POSTING, outage, resetOutage } from './scenarios/outage.js';

const suite = useSuite(resetOutage);

const board = () => `${suite.server.url}/outage/jobs`;

const jobOf = (jobs: Job[], id: string): Job | undefined =>
  jobs.find((j) => j.urls.some((u) => u.endsWith(`/outage/jobs/${id}`)));

/** Each posting the run left for the next fetch, by id, with the reason it logged. */
function leftForNextFetch(messages: string[]): Record<string, string> {
  const left = messages.flatMap((m) => {
    const hit = /left for the next fetch: \S+\/outage\/jobs\/(\d+) \((.+)\)$/.exec(m);
    return hit ? [[hit[1], hit[2]]] : [];
  });
  return Object.fromEntries(left);
}

describe('postings met during a temporary outage', () => {
  // 2026-09-21 to 09-30: Greenhouse's outage pages, the browser's own network error page and
  // navigations that never answered were each stored as a posting and dropped, never read again.
  it('stores none of them, and reads each on the next fetch', async () => {
    outage.on = true;
    const during = await runFetch(suite.api, [board()]);

    for (const p of Object.values(OUTAGE_POSTINGS)) {
      expect(outage.hits.get(p.id), `${p.title} never met the outage`).toBeGreaterThan(0);
    }
    const all = [...Object.values(OUTAGE_POSTINGS), UNRESOLVABLE_POSTING];
    const stored = all.flatMap((p) => jobOf(during.jobs, p.id) ?? []);
    expect(
      stored.map((j) => `${j.url} ${j.status} ${j.reason}`),
      'stored from the outage',
    ).toEqual([]);
    // A DNS failure's error page names DNS_PROBE_POSSIBLE, so the reason is the navigation's own.
    expect(leftForNextFetch(during.messages)).toEqual({
      [OUTAGE_POSTINGS.unavailable.id]: 'HTTP 503',
      [OUTAGE_POSTINGS.dropped.id]: 'ERR_EMPTY_RESPONSE',
      [OUTAGE_POSTINGS.silent.id]: 'no answer',
      [UNRESOLVABLE_POSTING.id]: 'ERR_NAME_NOT_RESOLVED',
    });

    outage.on = false;
    const after = await runFetch(suite.api, [board()]);

    for (const p of Object.values(OUTAGE_POSTINGS)) {
      const job = jobOf(after.jobs, p.id);
      expect(job?.title, `${p.title} was not read: ${JSON.stringify(job)}`).toBe(p.title);
    }
    expect(
      jobOf(after.jobs, UNRESOLVABLE_POSTING.id),
      'a host that never resolves',
    ).toBeUndefined();
  });
});
