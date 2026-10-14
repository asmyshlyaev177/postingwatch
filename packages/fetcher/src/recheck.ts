import { log } from '@postingwatch/core/debug';
import { CLOSED_SKIP_REASON } from '@postingwatch/core/types';
import * as api from './client.js';
import { linkedinDetailHttpHandler, linkedinPublicSearchHandler } from './handlers/linkedin.js';
import { fetchPageHttp } from './http-page.js';

/** LinkedIn is the one board whose reader tells a closed posting apart, and the extension's. */
const SITE = 'www.linkedin.com';
// Surveyed 2026-09-23: a hundred guest pages three seconds apart all came back whole.
const PACE_MS = 3000;
// A run's own budget, so a backlog of postings cannot hold the run open.
const RECHECK_LIMIT = 60;

export interface RecheckSummary {
  looked: number;
  closed: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A throttled guest gets an empty body or the sign-in wall; either ends the pass. */
const isWall = (text: string, resolvedUrl: string, url: string): boolean =>
  !text || linkedinPublicSearchHandler.isAuthRedirect?.(resolvedUrl, url) === true;

/**
 * A second look, over plain HTTP, at the notified LinkedIn postings the API names: the
 * guest page says whether applications are closed. What a pass cannot read waits a run.
 */
export async function recheckClosures(): Promise<RecheckSummary> {
  const candidates = (await api.recheckCandidates(SITE)).slice(0, RECHECK_LIMIT);
  const summary: RecheckSummary = { looked: 0, closed: 0 };
  for (const [i, { id, url }] of candidates.entries()) {
    if (i > 0) await sleep(PACE_MS);
    const { text, html, resolvedUrl } = await fetchPageHttp(url);
    if (isWall(text, resolvedUrl, url)) {
      log(`[recheck] ${url} did not come back: leaving the rest for the next run`, 'warn');
      break;
    }
    const closed = linkedinDetailHttpHandler.shouldSkipDetail?.(html) === CLOSED_SKIP_REASON;
    await api.recordRecheck(id, closed);
    summary.looked++;
    if (closed) summary.closed++;
  }
  if (candidates.length > 0) {
    log(
      `[recheck] looked at ${summary.looked} of ${candidates.length} posting(s) again: ${summary.closed} closed`,
    );
  }
  return summary;
}
