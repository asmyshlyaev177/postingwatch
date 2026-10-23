/**
 * A fetch run with the Google sweep and LinkedIn's guest search on one search browser,
 * whose tabs are polled while it runs: the only place the two meet is that browser.
 */

import path from 'node:path';
import { googleSweepDone } from '@postingwatch/core/log-formats';
import { openTabs, runFetch, type Api, type FetchOutcome } from './harness.js';
import { googleSearchUrl, googleSiteUrl } from './scenarios/google.js';
import { LINKEDIN_HOST, linkedinServedSearchUrl } from './scenarios/linkedin.js';

const POLL_MS = 500;

export interface SharedRun {
  outcome: FetchOutcome;
  /** The search browser's open tabs, one list per poll. */
  snapshots: string[][];
}

export const isLinkedinTab = (url: string): boolean => url.includes(`//${LINKEDIN_HOST}:`);
export const isGoogleTab = (url: string): boolean => url.includes('/google/lifts/');

export async function runGoogleBesideLinkedin(
  api: Api,
  serverUrl: string,
  env: Record<string, string> = {},
): Promise<SharedRun> {
  const base = path.join(api.dataDir, 'search-profile');
  // One profile is the base dir itself; a pool numbers them from 1.
  const profiles = [base, `${base}-1`, `${base}-2`];
  const snapshots: string[][] = [];
  let isDone = false;
  const run = runFetch(
    api,
    [googleSiteUrl(serverUrl), linkedinServedSearchUrl(new URL(serverUrl).port)],
    { GOOGLE_SEARCH_URL: googleSearchUrl(serverUrl, 'lifts'), ...env },
  ).finally(() => (isDone = true));

  while (!isDone) {
    for (const dir of profiles) {
      // A profile not launched yet, or closed by a rotation, has no browser to ask.
      const tabs = await openTabs(dir).catch(() => null);
      if (tabs) snapshots.push(tabs);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  return { outcome: await run, snapshots };
}

/** The scraper's list line for LinkedIn: every card on its search page was read. */
export const linkedinReadAll = (outcome: FetchOutcome, count: number): boolean =>
  outcome.messages.some((m) =>
    m.startsWith(`[scraper] ${LINKEDIN_HOST}: ${count} links → ${count} job links`),
  );

/** The sweep's closing event, logged only once it has run every query: a killed tab ends it early. */
export const googleSweptAll = (outcome: FetchOutcome): boolean =>
  outcome.events.includes(googleSweepDone.event);
