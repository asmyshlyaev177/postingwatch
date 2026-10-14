import { log } from '@postingwatch/core/debug';
import { CLOSED_SKIP_REASON } from '@postingwatch/core/types';
import * as api from './client.js';
import { detailProfileOf, forEachPageParallel, type DetailMeta } from './detail-pool.js';
import { linkedinPublicSearchHandler } from './handlers/linkedin.js';
import { rand } from './handlers/pace.js';
import { sleep } from './pool.js';

/** LinkedIn is the one board whose reader tells a closed posting apart, and the extension's. */
const SITE = 'www.linkedin.com';
// A run's own budget, so a backlog of postings cannot hold the run open.
const RECHECK_LIMIT = 60;
// The run's own LinkedIn detail reads: one tab, the guest session wiped before each page.
const PAGE_WAIT_MS = 2000;
const WORKERS = 1;
// A wall is one rate-limited page that clears on the next request; read on with no pause, 3 of 136
// pages were walled, two to three seconds apart none of 60 (developer/jobbot-linkedin-wall-research).
const PACE_MS = [2000, 3000] as const;
const WALL_PAUSE_MS = [5000, 10_000] as const;
const MAX_WALLS_IN_ROW = 3;

export interface RecheckSummary {
  looked: number;
  closed: number;
}

/** A throttled guest gets an empty or unread page, a bot wall or the sign-in wall; any ends the pass. */
const isWall = (url: string, text: string, meta: DetailMeta): boolean =>
  !text ||
  !!meta.retryReason ||
  !!meta.botWall ||
  linkedinPublicSearchHandler.isAuthRedirect?.(meta.resolvedUrl, url) === true;

/**
 * A second look, in the browser (plain HTTP met the guest wall on nearly every run of 2026-10-13/14),
 * at the notified LinkedIn postings the API names. What a pass cannot read waits a run.
 */
export async function recheckClosures(): Promise<RecheckSummary> {
  const candidates = (await api.recheckCandidates(SITE)).slice(0, RECHECK_LIMIT);
  const summary: RecheckSummary = { looked: 0, closed: 0 };
  if (candidates.length === 0) return summary;
  const idOf = new Map(candidates.map(({ id, url }) => [url, id]));
  let wallsInRow = 0;
  let read = 0;
  const pauseAfter = (range: readonly [number, number]) =>
    read < candidates.length ? sleep(Math.round(rand(...range))) : Promise.resolve();
  const options = {
    workers: WORKERS,
    waitMs: PAGE_WAIT_MS,
    profile: detailProfileOf(linkedinPublicSearchHandler),
  };
  await forEachPageParallel([...idOf.keys()], options, async (url, text, meta) => {
    const id = idOf.get(url);
    if (id === undefined) return;
    read++;
    if (isWall(url, text, meta)) {
      if (++wallsInRow >= MAX_WALLS_IN_ROW) {
        log(
          `[recheck] ${url} walled, ${wallsInRow} in a row: leaving the rest for the next run`,
          'warn',
        );
        return false;
      }
      log(`[recheck] ${url} walled: leaving it for the next run`, 'warn');
      await pauseAfter(WALL_PAUSE_MS);
      return;
    }
    wallsInRow = 0;
    const closed = linkedinPublicSearchHandler.shouldSkipDetail?.(meta.html) === CLOSED_SKIP_REASON;
    await api.recordRecheck(id, closed);
    summary.looked++;
    if (closed) summary.closed++;
    await pauseAfter(PACE_MS);
  });
  log(
    `[recheck] looked at ${summary.looked} of ${candidates.length} posting(s) again: ${summary.closed} closed`,
  );
  return summary;
}
