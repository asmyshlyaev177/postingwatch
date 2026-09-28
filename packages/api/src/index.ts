import path from 'node:path';
import { backupIfDue } from '@jobbot/core/backup';
import { config } from '@jobbot/core/config';
import { dbPath, getDb, reclaimFreePages, vacuumDb } from '@jobbot/core/db';
import type { DiskBytes } from '@jobbot/core/db';
import { log, logEvent, startRun } from '@jobbot/core/debug';
import { markFetchActive, markFetchIdle, scheduleDigest } from '@jobbot/core/digest';
import { backfillGhosts } from '@jobbot/core/ghost';
import { getJob } from '@jobbot/core/jobs';
import type { JobRow } from '@jobbot/core/jobs';
import * as fmt from '@jobbot/core/log-formats';
import { recoverProcessing, startWorker } from '@jobbot/core/queue';
import { pruneUrls } from '@jobbot/core/urls';
import type { ClassifyOutcome, SiteResult } from '@jobbot/core/types';
import { stopFetchRun } from './fetch-run.js';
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

fmt.setLogEvent(logEvent);
startRun(undefined, 'api');

getDb();
const recovered = recoverProcessing();
if (recovered > 0)
  log(`[api] re-queued ${recovered} job(s) left mid-classification by the last process`);
// Rows from before the ghost check; nothing to do once every row has a verdict.
const backfill = backfillGhosts();
if (backfill.assessed > 0) {
  log(`[ghost] assessed ${backfill.assessed} job(s) on record: ${backfill.ghosts} likely ghost(s)`);
}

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
  return upsert(job.id);
}

const worker = startWorker({
  onSettled: (job, outcome) => {
    for (const event of settledEvents(job, outcome)) app.broadcast(event);
    scheduleDigest();
  },
});

const app = createApp({
  onQueued: (id) => {
    worker.kick();
    for (const event of upsert(id)) app.broadcast(event);
  },
  onSubmitted: () => scheduleDigest(),
  onRechecked: (id) => {
    for (const event of upsert(id)) app.broadcast(event);
  },
  onFetchState: ({ active, walls }) => {
    if (active) markFetchActive();
    else markFetchIdle(walls.map(toSiteResult));
  },
});

// Passed jobs a crash left unnotified still go out.
scheduleDigest();

const server = app.listen(config.api.port, config.api.host, () => {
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

// A run is detached so stopping it reaches its whole process group; that also
// means it outlives this process unless it is taken down here.
const shutdown = async () => {
  server.close();
  stopFetchRun();
  await worker.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
