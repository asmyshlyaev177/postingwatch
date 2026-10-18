/**
 * LinkedIn's guest search landing on the rate limit's wall, in a real run: it is tried
 * again 5, 10 and 30 s later on a fresh session before the run counts it as walled.
 * Apart from walls.test.ts because a search walled every time waits out all 45 s.
 */

import { describe, it, expect } from 'vitest';
import { SITE_PROBLEMS } from '@postingwatch/core/health/site-problems';
import { healthOf, runFetch, useSuite } from './harness.js';
import {
  LINKEDIN_HOST,
  LINKEDIN_POSTINGS,
  linkedinSearchUrl,
  linkedinSlowSearchUrl,
  linkedinStats,
  linkedinWalledSearchUrl,
  resetLinkedin,
} from './scenarios/linkedin.js';

const suite = useSuite(resetLinkedin);
const port = () => new URL(suite.server.url).port;
const retries = (messages: string[]) =>
  messages.filter((m) => m.includes('landed on a wall: trying again in'));
/** Seconds between search requests, floored: each try waits its delay, then loads. */
const gapsS = () =>
  linkedinStats.searchesAt.slice(1).map((t, i) => Math.floor((t - linkedinStats.searchesAt[i]) / 1000));

describe('a LinkedIn search that lands on the rate limit', () => {
  // 2026-10-14: a wall is one rate-limited answer that clears on the next request.
  it('is read on the try after two walls', async () => {
    const outcome = await runFetch(suite.api, [linkedinWalledSearchUrl(port(), 2)]);

    expect(linkedinStats.searchesAt).toHaveLength(3);
    expect(retries(outcome.messages).map((m) => m.split(': ').at(-1))).toEqual([
      'trying again in 5 s',
      'trying again in 10 s',
    ]);
    const [first, second] = gapsS();
    expect(first).toBeGreaterThanOrEqual(5);
    expect(second).toBeGreaterThanOrEqual(10);
    const n = LINKEDIN_POSTINGS.length;
    expect(outcome.messages.some((m) => m.startsWith(`[scraper] ${LINKEDIN_HOST}: ${n} links`))).toBe(
      true,
    );
    expect(healthOf(outcome, LINKEDIN_HOST).problems).toEqual([]);
  });

  it('is a login wall in site health once the third retry is walled too', async () => {
    const outcome = await runFetch(suite.api, [linkedinSearchUrl(port())]);

    expect(linkedinStats.searchesAt).toHaveLength(4);
    const [first, second, third] = gapsS();
    expect(first).toBeGreaterThanOrEqual(5);
    expect(second).toBeGreaterThanOrEqual(10);
    expect(third).toBeGreaterThanOrEqual(30);
    expect(healthOf(outcome, LINKEDIN_HOST).problems).toEqual([SITE_PROBLEMS.authWall]);
  });
});

describe('several LinkedIn searches in one run', () => {
  // 2026-10-18: three searches started in the same second and the first landed on a wall.
  it('are read one after another, not side by side', async () => {
    const searches = ['Frontend', 'Fullstack'].map((k) => linkedinSlowSearchUrl(port(), k));
    const outcome = await runFetch(suite.api, searches, { SCRAPE_WORKERS: '3' });

    expect(linkedinStats.searchesAt).toHaveLength(2);
    expect(linkedinStats.maxSearching).toBe(1);
    expect(healthOf(outcome, LINKEDIN_HOST).problems).toEqual([]);
  });
});
