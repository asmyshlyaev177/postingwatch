import { config } from './config.js';
import { getDb } from './db.js';
import { computeDescriptionSimhash, computeSimhash, hammingDistance } from './simhash.js';
import { canonicalUrl } from './url.js';
import type { JobStatus } from './types.js';

export { computeDescriptionSimhash, computeSimhash };

/** A URL on record and the job it is an address of; no job for a row from before the jobs table. */
export interface KnownUrl {
  url: string;
  jobId: number | null;
}

interface UrlRow {
  url: string;
  job_id: number | null;
}

const toKnown = (r: UrlRow): KnownUrl => ({ url: r.url, jobId: r.job_id });

const DAY_MS = 86_400_000;

// A listing changes slowly: postings re-read from such pages within three days were all on record
// already (measured 2026-10-23; the figures are in fetcher/src/CLAUDE.md).
export const LIST_PAGE_RECHECK_DAYS = 3;
const LIST_PAGE_RECHECK_MS = LIST_PAGE_RECHECK_DAYS * DAY_MS;

/**
 * Every URL on record, and every list page still skipped: the ATS registry mines these for
 * board tokens, and the Google sweep stops paging a query that brings only these.
 */
export function knownUrls(now = Date.now()): string[] {
  const rows = getDb()
    .prepare('SELECT url FROM urls UNION SELECT url FROM list_pages WHERE read_at > ?')
    .all(now - LIST_PAGE_RECHECK_MS) as Array<{ url: string }>;
  return rows.map((r) => r.url);
}

/** The record of a URL's canonical form; null when new. Another shape of the same job is new too. */
export function findUrl(url: string): KnownUrl | null {
  const row = getDb()
    .prepare('SELECT url, job_id FROM urls WHERE url = ?')
    .get(canonicalUrl(url)) as UrlRow | undefined;
  return row ? toKnown(row) : null;
}

/** A record was listed again: keep it, and its job, from aging out. */
export function touchUrl(url: string, now = Date.now()): void {
  getDb().prepare('UPDATE urls SET last_seen_at = ? WHERE url = ?').run(now, canonicalUrl(url));
}

/** Put a URL on record, as an address of `jobId` when there is one. A row tied to a job keeps it. */
export function addUrl(url: string, jobId: number | null, now = Date.now()): void {
  const key = canonicalUrl(url);
  getDb()
    .prepare(
      `INSERT INTO urls (url, job_id, last_seen_at) VALUES (?, ?, ?)
       ON CONFLICT(url) DO UPDATE SET
         job_id = COALESCE(urls.job_id, excluded.job_id),
         last_seen_at = excluded.last_seen_at`,
    )
    .run(key, jobId, now);
}

/** Date a read of each list page, in one transaction. */
export function recordListPages(urls: string[], now = Date.now()): void {
  const db = getDb();
  const upsert = db.prepare(
    `INSERT INTO list_pages (url, read_at) VALUES (?, ?)
     ON CONFLICT(url) DO UPDATE SET read_at = excluded.read_at`,
  );
  db.transaction(() => {
    for (const url of urls) upsert.run(canonicalUrl(url), now);
  })();
}

/** When a list page was last read; null for one never read as a list. */
export function listPageReadAt(url: string): number | null {
  const row = getDb()
    .prepare('SELECT read_at FROM list_pages WHERE url = ?')
    .get(canonicalUrl(url)) as { read_at: number } | undefined;
  return row?.read_at ?? null;
}

/** Read as a list within LIST_PAGE_RECHECK_DAYS, so the link check skips it. */
export const isListPageFresh = (url: string, now: number): boolean =>
  (listPageReadAt(url) ?? -Infinity) > now - LIST_PAGE_RECHECK_MS;

/** Store a page's fingerprint on its URL, putting the URL on record if it was not. */
export function rememberSimhash(url: string, simhash: string, now = Date.now()): void {
  const key = canonicalUrl(url);
  getDb()
    .prepare(
      `INSERT INTO urls (url, simhash, last_seen_at) VALUES (?, ?, ?)
       ON CONFLICT(url) DO UPDATE SET simhash = excluded.simhash`,
    )
    .run(key, simhash, now);
}

export interface SimhashMatch extends KnownUrl {
  distance: number;
  /** The verdict of the job behind the address; null for an imported one. */
  status: JobStatus | null;
  reason: string | null;
}

type MatchRow = UrlRow & { simhash: string; status: JobStatus | null; reason: string | null };

/**
 * Every fingerprint within SIMHASH_THRESHOLD, nearest first; `exceptJobId` is
 * skipped so a requeue never matches itself. Linear: SQLite cannot index Hamming.
 */
export function findSimhashMatches(simhash: string, exceptJobId?: number): SimhashMatch[] {
  const rows = getDb()
    .prepare(
      `SELECT u.url, u.simhash, u.job_id, j.status, j.reason FROM urls u
       LEFT JOIN jobs j ON j.id = u.job_id
       WHERE u.simhash IS NOT NULL AND (u.job_id IS NULL OR u.job_id != ?)`,
    )
    .all(exceptJobId ?? -1) as MatchRow[];
  const matches: SimhashMatch[] = [];
  for (const r of rows) {
    const distance = hammingDistance(simhash, r.simhash);
    if (distance > config.simhashThreshold) continue;
    matches.push({ ...toKnown(r), distance, status: r.status, reason: r.reason });
  }
  return matches.sort((a, b) => a.distance - b.distance);
}

/** Every address of one job becomes an address of another: a merge. */
export function moveUrls(fromJobId: number, toJobId: number): void {
  getDb().prepare('UPDATE urls SET job_id = ? WHERE job_id = ?').run(toJobId, fromJobId);
}

/** SEEN_TTL_DAYS, or ten times MAX_AGE_DAYS while it is 0: well past the window a listing is read in. */
export function getSeenTtlDays(): number {
  return config.seenTtlDays > 0 ? config.seenTtlDays : config.maxAgeDays * 10;
}

/** Forget URLs not listed and list pages not read for SEEN_TTL_DAYS, and jobs left with no address. */
export function pruneUrls(now = Date.now()): void {
  const db = getDb();
  const ttl = getSeenTtlDays() * DAY_MS;
  db.transaction(() => {
    db.prepare('DELETE FROM urls WHERE last_seen_at < ?').run(now - ttl);
    // A list page forgotten early would be read again before it is due.
    db.prepare('DELETE FROM list_pages WHERE read_at < ?').run(
      now - Math.max(ttl, LIST_PAGE_RECHECK_MS),
    );
    db.prepare(
      'DELETE FROM jobs WHERE NOT EXISTS (SELECT 1 FROM urls WHERE urls.job_id = jobs.id)',
    ).run();
  })();
}
