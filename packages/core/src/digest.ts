import { config } from './config.js';
import { getDb } from './db.js';
import { log } from './debug.js';
import * as fmt from './log-formats.js';
import { shownStatusSql } from './jobs.js';
import { isTelegramEnabled, sendNotification } from './notifier.js';
import { queueCounts } from './queue.js';
import { jobIdKey } from './url.js';
import { JOB_STATUS, type SiteResult } from './types.js';

const RETRY_MS = 5 * 60_000;

let timer: ReturnType<typeof setTimeout> | null = null;
let fetchActiveUntil = 0;
let walls: SiteResult[] = [];

/**
 * A fetch in flight is activity even while it submits nothing: a captcha wait or
 * one slow site would otherwise let the window expire mid-session.
 */
export function markFetchActive(ttlMs = config.fetchActiveTtlMs): void {
  fetchActiveUntil = Date.now() + ttlMs;
  scheduleDigest();
}

/** The run is over. `siteWalls` ride along so a blocked site is reported in the digest. */
export function markFetchIdle(siteWalls: SiteResult[] = []): void {
  fetchActiveUntil = 0;
  if (siteWalls.length > 0) walls = [...walls, ...siteWalls];
  scheduleDigest();
}

/**
 * One notification for everything passed since the last, once the queue has been
 * quiet for the debounce window. Every call restarts that window.
 */
export function scheduleDigest(delayMs = config.notifyDebounceMs): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    runDigest().catch((err: unknown) => {
      log(`[digest] failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      scheduleDigest(RETRY_MS);
    });
  }, delayMs);
}

/** Drops the pending window, so a stopping process is not held open by it. */
export function stopDigest(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}

interface PassedRow {
  id: number;
  site: string;
  url: string;
  title: string | null;
  company: string | null;
  posted: string | null;
}

function siteConfig(name: string): SiteResult['site'] {
  return { key: name, name, url: '', enabled: true };
}

/** Unnotified jobs that read as passed, by site; a ghost read as dropped stays out. */
function collect(): { results: SiteResult[]; jobIds: number[] } {
  const jobs = getDb()
    .prepare(
      `SELECT j.id, j.site, j.url, j.title, j.company, j.posted FROM jobs j
       WHERE ${shownStatusSql()} = ? AND j.notified_at IS NULL ORDER BY j.id`,
    )
    .all(JOB_STATUS.passed) as PassedRow[];
  const bySite = new Map<string, SiteResult>();
  for (const j of jobs) {
    const result = bySite.get(j.site) ?? { site: siteConfig(j.site), newEntries: [] };
    result.newEntries.push({
      id: jobIdKey(j.url) ?? j.url,
      url: j.url,
      title: j.title ?? undefined,
      company: j.company ?? undefined,
      posted: j.posted ?? undefined,
    });
    bySite.set(j.site, result);
  }
  return { results: [...bySite.values()], jobIds: jobs.map((j) => j.id) };
}

/**
 * Notify now. False when the queue is busy or there was nothing to report;
 * throws on a delivery failure, leaving every job unmarked for the next attempt.
 */
export async function runDigest(now = Date.now()): Promise<boolean> {
  const { pending, processing } = queueCounts();
  // Wall clock, not `now`: that one is the stamp written on what goes out.
  if (pending + processing > 0 || Date.now() < fetchActiveUntil) {
    scheduleDigest();
    return false;
  }
  const { results: passed, jobIds } = collect();
  // Taken before the await: a run finishing mid-send must not have its walls
  // marked as delivered by this one.
  const reporting = walls;
  walls = [];
  const results = [...passed, ...reporting];
  if (results.length === 0) return false;
  // With per-job streaming on, the batch channels stay quiet (as they always have).
  const stream = config.telegram.streamEntries && isTelegramEnabled();
  try {
    await sendNotification(results, { skipTelegram: stream, skipEmail: stream });
  } catch (err) {
    // The jobs stay unmarked for the retry, so the walls have to come back too.
    walls = [...reporting, ...walls];
    throw err;
  }
  const db = getDb();
  const markJob = db.prepare('UPDATE jobs SET notified_at = ? WHERE id = ?');
  db.transaction(() => {
    for (const id of jobIds) markJob.run(now, id);
  })();
  fmt.digestSent.log({ jobs: jobIds.length });
  return true;
}
