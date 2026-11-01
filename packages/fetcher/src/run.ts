import { log, logEvent, startRun } from '@postingwatch/core/debug';
import * as fmt from '@postingwatch/core/log-formats';
import * as api from './client.js';
import { recheckClosures } from './recheck.js';
import { loadSiteConfigs } from './sites.js';
import { runAllSites } from './scraper.js';
import { recordParses, watchedFields } from './handler-health.js';
import { allHandlers } from './handlers/index.js';
import { recordRun } from './site-health.js';
import type { FetchResult } from './types.js';
import { RUN_STARTED_AT_ENV, type SiteWall } from '@postingwatch/api/contract';

fmt.setLogEvent(logEvent);

/**
 * Sites that answered with a login wall or a bot challenge. They go to the API
 * with the run's end, so one digest reports them beside the postings.
 */
const collectWalls = (results: FetchResult[]): SiteWall[] =>
  results
    .filter((r) => r.authRequired || r.botBlocked)
    .map((r) => ({
      site: r.site.name,
      url: r.site.url,
      authRequired: r.authRequired,
      botBlocked: r.botBlocked,
      landedUrl: r.landedUrl,
    }));

/** When this run was launched: the API that spawned it says, or else this process began it. */
const getRunStartedAt = (): number =>
  Number(process.env[RUN_STARTED_AT_ENV]) || Math.round(performance.timeOrigin);

/** Never fatal: a run that finished still finished, digest or no digest. */
async function declareFetchState(
  active: boolean,
  startedAt: number,
  walls: SiteWall[] = [],
): Promise<void> {
  await api.setFetchState(active, startedAt, walls).catch((err: unknown) => {
    log(
      `[fetch] could not report the run as ${active ? 'started' : 'finished'}: ${err instanceof Error ? err.message : String(err)}`,
      'error',
    );
  });
}

/** Never fatal: the run's postings are in, whether the second look got through or not. */
async function recheckOrLog(): Promise<void> {
  try {
    await recheckClosures();
  } catch (err) {
    log(`[recheck] stopped: ${err instanceof Error ? err.message : String(err)}`, 'warn');
  }
}

/**
 * One fetch: walk every site, submit what they list, report the walls. The
 * API classifies in the background and sends the digest.
 */
export async function runOnce(): Promise<FetchResult[]> {
  const startedAt = getRunStartedAt();
  const sites = loadSiteConfigs();
  if (sites.length === 0) {
    fmt.schedulerNoSiteConfigs.log();
    return [];
  }

  // The health probe is the reachability check: with the API down nothing is fetched.
  await api.checkApi();
  const runId = startRun(undefined, 'fetch');
  const started = Date.now();
  fmt.schedulerRunStarted.log({ runId, startTime: new Date(started).toISOString() });

  await declareFetchState(true, startedAt);
  let results: FetchResult[];
  try {
    results = await runAllSites(sites);
  } catch (err) {
    // The run is over either way; leaving it declared active would hold the
    // digest back until its TTL expires.
    await declareFetchState(false, startedAt);
    throw err;
  }
  recordRun(results);
  recordParses(
    results.flatMap((r) => r.parses ?? []),
    new Map(allHandlers().map((h) => [h.name, watchedFields(h)])),
  );
  await recheckOrLog();
  await declareFetchState(false, startedAt, collectWalls(results));

  const durationSecs = Number(((Date.now() - started) / 1000).toFixed(1));
  const errors = results.filter((r) => r.error);
  if (errors.length > 0) {
    fmt.schedulerSitesWithErrors.log();
    errors.forEach((r) => fmt.schedulerSiteError.log({ siteName: r.site.name, error: r.error! }));
  }
  const submitted = results.reduce((n, r) => n + r.submitted, 0);
  log(
    `[fetch] submitted ${submitted} posting${submitted === 1 ? '' : 's'} from ${results.length} site${results.length === 1 ? '' : 's'} — the API classifies them and sends the digest`,
  );
  fmt.schedulerDone.log({ durationSecs });
  return results;
}
