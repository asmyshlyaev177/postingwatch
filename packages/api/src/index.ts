import path from 'node:path';
import { backupIfDue } from '@jobbot/core/backup';
import { config, settingsFile } from '@jobbot/core/config';
import { dbPath, getDb, reclaimFreePages, vacuumDb } from '@jobbot/core/db';
import type { DiskBytes } from '@jobbot/core/db';
import { log, logEvent, startRun } from '@jobbot/core/debug';
import { markFetchActive, markFetchIdle, scheduleDigest } from '@jobbot/core/digest';
import { backfillGhosts, rejudgeGhosts } from '@jobbot/core/ghost';
import { getJob } from '@jobbot/core/jobs';
import type { JobRow } from '@jobbot/core/jobs';
import * as fmt from '@jobbot/core/log-formats';
import { clearModelOutage } from '@jobbot/core/model-health';
import { recoverProcessing, startWorker } from '@jobbot/core/queue';
import { ensureSettingsFile } from '@jobbot/core/settings';
import { claimStore } from '@jobbot/core/store-lock';
import { pruneUrls } from '@jobbot/core/urls';
import type { ClassifyOutcome, SiteResult } from '@jobbot/core/types';
import { logToRun, stopFetchRun } from './fetch-run.js';
import { stopSiteBrowsers } from './site-browser.js';
import { createApp } from './server.js';
import type { JobEvent, SiteWall } from './contract.js';

/** The wire shape carries a site name; the notifier wants a whole SiteConfig. */
const toSiteResult = (wall: SiteWall): SiteResult => ({
  site: { key: wall.site, name: wall.site, url: wall.url, enabled: true },
  newEntries: [],
  authRequired: wall.authRequired,
  botBlocked: wall.botBlocked,
  landedUrl: wall.landedUrl,
});

// The model's failures happen here, not in the fetcher: copied into the run's log, the
// dashboard's Log shows them beside the postings they failed on.
const RUN_LOG_EVENTS: ReadonlySet<string> = new Set([
  fmt.queueNoModelAnswer.event,
  fmt.queueJobFailed.event,
  fmt.queueModelDown.event,
  fmt.queueLlmUnavailable.event,
]);
fmt.setLogEvent((event, fields, msg, level) => {
  logEvent(event, fields, msg, level);
  if (RUN_LOG_EVENTS.has(event)) logToRun(msg);
});
startRun(undefined, 'api');

// Before the store is touched: recoverProcessing() would take another API's jobs in flight.
const claim = claimStore(config.dataDir);
if (!claim.ok) {
  const holder = claim.holderPid ? ` (pid ${claim.holderPid})` : '';
  log(
    `[api] Another API${holder} is already running on ${config.dataDir}. Stop it first: ` +
      `each API runs a worker, and two would classify the same jobs.`,
    'error',
  );
  process.exit(1);
}

// The defaults apply whether or not the file exists, so failing to write it is no reason to stop.
try {
  if (ensureSettingsFile()) log(`[settings] wrote ${settingsFile} with the defaults`);
} catch (err) {
  log(
    `[settings] could not write ${settingsFile}: ${err instanceof Error ? err.message : String(err)}`,
    'error',
  );
}

getDb();
const recovered = recoverProcessing();
if (recovered > 0)
  log(`[api] re-queued ${recovered} job(s) left mid-classification by the last process`);
// Rows from before the ghost check; nothing to do once every row has a verdict.
const backfill = backfillGhosts();
if (backfill.assessed > 0) {
  log(`[ghost] assessed ${backfill.assessed} job(s) on record: ${backfill.ghosts} likely ghost(s)`);
}
// A weight lowered since a verdict was stored: the signals stay, the verdict follows the score.
const rejudged = rejudgeGhosts();
if (rejudged.cleared > 0)
  log(`[ghost] cleared ${rejudged.cleared} job(s) the weights no longer flag`);

const mb = (bytes: number): string => `${(bytes / 1_048_576).toFixed(1)} MB`;
const describeDisk = ({ file, wal }: DiskBytes): string => `${mb(file)} + ${mb(wal)} WAL`;

// Before the worker and the server start, since VACUUM blocks the event loop while it rewrites the
// file. It is upkeep: a lock another process holds, or a full disk, must not stop the API starting.
try {
  const { before, after } = vacuumDb();
  log(`[db] vacuumed: ${describeDisk(before)} → ${describeDisk(after)}`);
} catch (err) {
  log(`[db] vacuum failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
}

// The API is the one long-lived process, so it is the scheduler: the archive
// stays a day old at most, whatever the fetch cadence.
const HOUSEKEEPING_MS = 24 * 3_600_000;
async function housekeeping(): Promise<void> {
  pruneUrls();
  const pages = reclaimFreePages();
  if (pages > 0) log(`[db] handed ${pages} free page(s) back`);
  try {
    const backup = await backupIfDue({
      source: dbPath(),
      dir: path.join(config.dataDir, 'backups'),
      maxAgeMs: HOUSEKEEPING_MS,
    });
    if (backup) {
      const { jobs, urls } = backup.inspection;
      log(
        `[backup] ${path.basename(backup.archive)}: ${jobs} jobs / ${urls} urls, ${backup.kept} kept`,
      );
    }
  } catch (err) {
    log(`[backup] failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}
void housekeeping();
setInterval(() => void housekeeping(), HOUSEKEEPING_MS).unref();

const upsert = (id: number): JobEvent[] => {
  const job = getJob(id);
  return job ? [{ type: 'upsert', job }] : [];
};

/** What the dashboards learn when a job settles: its row as it is now, or that it merged into another. */
function settledEvents(job: JobRow, outcome: ClassifyOutcome | null): JobEvent[] {
  if (outcome?.status === 'duplicate') {
    return [{ type: 'remove', id: job.id }, ...upsert(outcome.duplicateOf)];
  }
  // A sibling the job named names it back, so its ghost verdict may have changed too.
  return [job.id, ...(outcome?.siblings ?? [])].flatMap(upsert);
}

const worker = startWorker({
  onSettled: (job, outcome) => {
    for (const event of settledEvents(job, outcome)) app.broadcast(event);
    scheduleDigest();
  },
  // Every posting a run fetches now would only wait in the queue.
  onModelDown: (_outage, held) => {
    stopFetchRun('the AI model is not answering');
    for (const id of held) for (const event of upsert(id)) app.broadcast(event);
    app.broadcast({ type: 'model' });
  },
});

/** A fetch run launched after the model went down is the go-ahead to try it again. */
function resumeAfterModelDown(runStartedAt: number | undefined): void {
  if (!clearModelOutage(runStartedAt)) return;
  worker.kick();
  app.broadcast({ type: 'model' });
}

const app = createApp({
  onQueued: (id) => {
    worker.kick();
    for (const event of upsert(id)) app.broadcast(event);
  },
  onSubmitted: () => scheduleDigest(),
  onRechecked: (id) => {
    for (const event of upsert(id)) app.broadcast(event);
  },
  onFetchState: ({ active, walls, startedAt }) => {
    if (!active) {
      markFetchIdle(walls.map(toSiteResult));
      return;
    }
    markFetchActive();
    resumeAfterModelDown(startedAt);
  },
});

// Passed jobs a crash left unnotified still go out.
scheduleDigest();

const server = app.createServer().listen(config.api.port, config.api.host, () => {
  log(`[api] listening on http://${config.api.host}:${config.api.port}`);
});

// Without this the raw EADDRINUSE stack scrolls past and it looks like "the API didn't start".
server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    log(
      `[api] Port ${config.api.port} is already in use — free it or set DASHBOARD_PORT to another port.`,
      'error',
    );
  } else {
    log(`[api] ${err.message}`, 'error');
  }
  process.exit(1);
});

// Ends the run's tree at once and records the run as stopped. Left alone, a run outlives this
// process on POSIX; on Windows Node's job object ends the fetcher, but not the Python under uv.
const shutdown = async () => {
  server.close();
  stopFetchRun();
  stopSiteBrowsers();
  await worker.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
