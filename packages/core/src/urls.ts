import { config } from './config.js';
import { getDb } from './db.js';
import { computeDescriptionSimhash, computeSimhash, hammingDistance } from './simhash.js';
import { canonicalUrl } from './url.js';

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

/** Every URL on record. The ATS registry mines these for board tokens. */
export function knownUrls(): string[] {
  const rows = getDb().prepare('SELECT url FROM urls').all() as Array<{ url: string }>;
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
}

/**
 * The nearest fingerprint within SIMHASH_THRESHOLD, or null; `exceptJobId` is
 * skipped so a requeue never matches itself. Linear: SQLite cannot index Hamming.
 */
export function findSimhashDuplicate(simhash: string, exceptJobId?: number): SimhashMatch | null {
  const rows = getDb()
    .prepare(
      `SELECT url, simhash, job_id FROM urls
       WHERE simhash IS NOT NULL AND (job_id IS NULL OR job_id != ?)`,
    )
    .all(exceptJobId ?? -1) as Array<UrlRow & { simhash: string }>;
  let best: SimhashMatch | null = null;
  for (const r of rows) {
    const distance = hammingDistance(simhash, r.simhash);
    if (distance > config.simhashTreshold) continue;
    if (!best || distance < best.distance) best = { ...toKnown(r), distance };
  }
  return best;
}

/** Every address of one job becomes an address of another: a merge. */
export function moveUrls(fromJobId: number, toJobId: number): void {
  getDb().prepare('UPDATE urls SET job_id = ? WHERE job_id = ?').run(toJobId, fromJobId);
}

/** Forget URLs not listed for SEEN_TTL_DAYS, and the jobs left with no address. */
export function pruneUrls(now = Date.now()): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare('DELETE FROM urls WHERE last_seen_at < ?').run(
      now - config.seenTtlDays * 86_400_000,
    );
    db.prepare(
      'DELETE FROM jobs WHERE NOT EXISTS (SELECT 1 FROM urls WHERE urls.job_id = jobs.id)',
    ).run();
  })();
}
