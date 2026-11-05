import type Database from 'better-sqlite3';
import { config } from './config.js';
import { getDb } from './db.js';
import {
  assessGhost,
  ghostOf,
  GHOST_VERDICT,
  noteGhost,
  readGhost,
  recordRecheck,
  toGhostColumns,
} from './ghost.js';
import type { GhostAssessment, GhostVerdict } from './ghost.js';
import { fillWorkTypes } from './later-work-types.js';
import * as fmt from './log-formats.js';
import { addUrl, findUrl, isListPageFresh, touchUrl } from './urls.js';
import { canonicalUrl } from './url.js';
import { CLOSED_SKIP_REASON, JOB_STATUS, type JobFacts, type JobStatus } from './types.js';

export interface JobRow {
  id: number;
  status: JobStatus;
  reason: string | null;
  site: string;
  url: string;
  title: string | null;
  company: string | null;
  posted: string | null;
  locations: string | null;
  facts: string;
  created_at: number;
  classified_at: number | null;
  notified_at: number | null;
  ghost: GhostVerdict | null;
  ghost_signals: string | null;
}

// Links a running fetch claimed but has not submitted, so two workers cannot
// both fetch one job. In memory: the coordination lasts a single fetch.
const RESERVATION_MS = 6 * 3_600_000;
let reservations: { db: Database.Database; until: Map<string, number> } | null = null;

function reserved(now: number): Map<string, number> {
  const db = getDb();
  if (reservations?.db !== db) reservations = { db, until: new Map() };
  for (const [key, until] of reservations.until) if (until <= now) reservations.until.delete(key);
  return reservations.until;
}

export interface LinkVerdicts {
  unseen: string[];
}

/**
 * Which of a listing's links are new: neither on record nor claimed by a
 * running fetch. The new ones are claimed here, in listing order.
 */
export function filterLinks(urls: string[], now = Date.now()): LinkVerdicts {
  const held = reserved(now);
  const unseen: string[] = [];
  getDb().transaction(() => {
    for (const url of urls) {
      const known = findUrl(url);
      if (known) {
        touchUrl(known.url, now);
        continue;
      }
      // A list page re-read before it is due leads to postings already read (fetcher/src/CLAUDE.md).
      if (isListPageFresh(url, now)) continue;
      const key = canonicalUrl(url);
      if (held.has(key)) continue;
      held.set(key, now + RESERVATION_MS);
      unseen.push(url);
    }
  })();
  return { unseen };
}

/**
 * The claiming fetch is over, so links it never submitted are new again; only a
 * fetch that dies unreported still holds them the six hours.
 */
export function releaseLinkClaims(): void {
  reservations?.until.clear();
}

/** The ghost verdict needs no model, so the answer carries it and a source can show it. */
export type SubmitResult =
  | { status: 'queued'; id: number; ghost: GhostAssessment }
  | {
      status: 'known';
      id: number | null;
      ghost: GhostAssessment | null;
      /** The job's status after the later reader's facts were looked at; null with no job. */
      jobStatus: JobStatus | null;
    };

function insertJob(facts: JobFacts, ghost: GhostAssessment, now: number): number {
  const res = getDb()
    .prepare(
      `INSERT INTO jobs (status, site, url, title, company, posted, facts, created_at, ghost,
         ghost_signals)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      JOB_STATUS.pending,
      facts.site,
      facts.resolvedUrl ?? facts.url,
      facts.title ?? null,
      facts.company ?? null,
      facts.posted ?? null,
      JSON.stringify(facts),
      now,
      ...toGhostColumns(ghost),
    );
  return Number(res.lastInsertRowid);
}

/** A reader that finds a posting on record closed has looked at it again, and that look counts. */
const ghostOfKnown = (jobId: number, facts: JobFacts, now: number): GhostAssessment | null =>
  facts.skipReason === CLOSED_SKIP_REASON ? recordRecheck(jobId, true, now) : ghostOf(jobId);

/**
 * Queue a posting's facts. A URL on record, or one whose landing page is, is never queued twice:
 * the caller learns which job holds it, and its work types fill a job that stated none.
 */
export function submitJob(facts: JobFacts, now = Date.now()): SubmitResult {
  return getDb().transaction((): SubmitResult => {
    reserved(now).delete(canonicalUrl(facts.url));
    const own = findUrl(facts.url);
    const known = own ?? (facts.resolvedUrl ? findUrl(facts.resolvedUrl) : null);
    if (known) {
      // A closed posting redirects to its board, which is on record: its own URL goes on record
      // too, or every fetch offers it again.
      addUrl(facts.url, known.jobId, now);
      if (facts.resolvedUrl) addUrl(facts.resolvedUrl, known.jobId, now);
      if (known.jobId === null) return { status: 'known', id: null, ghost: null, jobStatus: null };
      // A landing page alone can be a closed posting's board, held by a job of another posting.
      const jobStatus = fillWorkTypes(known.jobId, own ? facts.workTypes : undefined, now);
      const ghost = ghostOfKnown(known.jobId, facts, now);
      return { status: 'known', id: known.jobId, ghost, jobStatus };
    }
    const ghost = assessGhost({
      site: facts.site,
      title: facts.title ?? null,
      company: facts.company ?? null,
      createdAt: now,
      facts,
    });
    const id = insertJob(facts, ghost, now);
    addUrl(facts.url, id, now);
    if (facts.resolvedUrl) addUrl(facts.resolvedUrl, id, now);
    noteGhost(facts.resolvedUrl ?? facts.url, ghost);
    return { status: 'queued', id, ghost };
  })();
}

// ── Read side: what the dashboard shows ──────────────────────────────────────

export interface JobView {
  id: number;
  status: JobStatus;
  reason: string | null;
  site: string;
  url: string;
  /** Every address on record for the job, the listed and landed ones alike. */
  urls: string[];
  title: string | null;
  company: string | null;
  posted: string | null;
  /** Places a 'geo' job is limited to. */
  locations: string[] | null;
  createdAt: number;
  classifiedAt: number | null;
  /** Null for a row the check has not reached yet. */
  ghost: GhostAssessment | null;
}

export interface JobsQuery {
  status?: JobStatus[];
  /** Only likely ghosts, whatever their status. */
  ghost?: boolean;
  q?: string;
  /** Only jobs created at or after this time (ms). */
  since?: number;
  /** Page cursor: only jobs older than this id. */
  before?: number;
  limit: number;
}

const DAY_MS = 86_400_000;

/** The start of a `days` window: `maxAgeDays` when unsaid, no start for 0 (all time). */
export function sinceOfDays(
  days: number | undefined,
  maxAgeDays: number,
  now = Date.now(),
): number | undefined {
  const window = days ?? maxAgeDays;
  return window > 0 ? now - window * DAY_MS : undefined;
}

/**
 * The status a job reads as. GHOST_AS_DROPPED shows a passed or geo ghost as dropped,
 * and nothing stored changes, so turning it off undoes it.
 */
export function shownStatusSql(): string {
  if (!config.ghostAsDropped) return 'j.status';
  const { passed, geo, dropped } = JOB_STATUS;
  return `(CASE WHEN j.ghost = '${GHOST_VERDICT.ghost}' AND j.status IN ('${passed}', '${geo}')
    THEN '${dropped}' ELSE j.status END)`;
}

const viewSelect = (): string => `
  SELECT j.id, ${shownStatusSql()} AS status, j.status AS stored_status, j.reason, j.site, j.url,
         j.title, j.company, j.posted, j.locations, j.created_at, j.classified_at, j.ghost,
         j.ghost_signals,
         (SELECT json_group_array(u.url) FROM urls u WHERE u.job_id = j.id) AS urls
  FROM jobs j`;

type ViewRow = Omit<JobRow, 'facts' | 'notified_at'> & { urls: string; stored_status: JobStatus };

/** Only the ghost rule moves a status, so a moved one is a ghost read as dropped. */
function reasonOf(r: ViewRow, ghost: GhostAssessment | null): string | null {
  if (r.status === r.stored_status || !ghost) return r.reason;
  return fmt.scraperDropGhost.reason({ url: r.url, signals: ghost.signals.map((s) => s.id) });
}

function toView(r: ViewRow): JobView {
  const ghost = readGhost(r);
  return {
    id: r.id,
    status: r.status,
    reason: reasonOf(r, ghost),
    site: r.site,
    url: r.url,
    urls: JSON.parse(r.urls) as string[],
    title: r.title,
    company: r.company,
    posted: r.posted,
    locations: r.locations ? (JSON.parse(r.locations) as string[]) : null,
    createdAt: r.created_at,
    classifiedAt: r.classified_at,
    ghost,
  };
}

/** A substring LIKE pattern with the user's own wildcards escaped. */
const like = (q: string): string => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

/** The WHERE clause of a query, shared by the list and the counts so the tabs add up to the list. */
function whereOf(query: Omit<JobsQuery, 'limit'>): { clause: string; params: unknown[] } {
  const where: string[] = [];
  const params: unknown[] = [];
  if (query.status?.length) {
    where.push(`${shownStatusSql()} IN (${query.status.map(() => '?').join(', ')})`);
    params.push(...query.status);
  }
  if (query.ghost) where.push(`j.ghost = '${GHOST_VERDICT.ghost}'`);
  if (query.q) {
    where.push(
      `(j.title LIKE ? ESCAPE '\\' OR j.company LIKE ? ESCAPE '\\' OR j.url LIKE ? ESCAPE '\\')`,
    );
    params.push(like(query.q), like(query.q), like(query.q));
  }
  if (query.since !== undefined) {
    where.push('j.created_at >= ?');
    params.push(query.since);
  }
  if (query.before !== undefined) {
    where.push('j.id < ?');
    params.push(query.before);
  }
  return { clause: where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '', params };
}

/** Newest first, `limit` at a time. `next` is the cursor for the page after, null at the end. */
export function listJobs(query: JobsQuery): { items: JobView[]; next: number | null } {
  const { clause, params } = whereOf(query);
  const rows = getDb()
    .prepare(`${viewSelect()}${clause} ORDER BY j.id DESC LIMIT ?`)
    .all(...params, query.limit) as ViewRow[];
  const items = rows.map(toView);
  const next = items.length === query.limit ? items[items.length - 1].id : null;
  return { items, next };
}

/** Every status's count, plus how many of those jobs are likely ghosts. */
export type JobCounts = Record<JobStatus, number> & { ghost: number };

/** How many jobs of each status a window and a search hold, and how many are likely ghosts. */
export function countJobs(query: Pick<JobsQuery, 'q' | 'since'>): JobCounts {
  const { clause, params } = whereOf(query);
  const rows = getDb()
    .prepare(
      `SELECT ${shownStatusSql()} AS status, COUNT(*) AS n,
         COUNT(*) FILTER (WHERE j.ghost = '${GHOST_VERDICT.ghost}') AS ghosts
       FROM jobs j${clause} GROUP BY 1`,
    )
    .all(...params) as Array<{ status: JobStatus; n: number; ghosts: number }>;
  const counts = {
    ...Object.fromEntries(Object.values(JOB_STATUS).map((s) => [s, 0])),
    ghost: 0,
  } as JobCounts;
  for (const r of rows) {
    counts[r.status] = r.n;
    counts.ghost += r.ghosts;
  }
  return counts;
}

export function getJob(id: number): JobView | null {
  const row = getDb().prepare(`${viewSelect()} WHERE j.id = ?`).get(id) as ViewRow | undefined;
  return row ? toView(row) : null;
}

export interface JobDetail extends JobView {
  facts: JobFacts;
}

/** A job with the facts it was submitted with. The list leaves them out: the text alone averages 12 KB a row. */
export function getJobDetail(id: number): JobDetail | null {
  const view = getJob(id);
  if (!view) return null;
  const row = getDb().prepare('SELECT facts FROM jobs WHERE id = ?').get(id) as
    | Pick<JobRow, 'facts'>
    | undefined;
  return row ? { ...view, facts: JSON.parse(row.facts) as JobFacts } : null;
}

/** Every company on record, for the settings blacklist to suggest from. */
export function knownCompanies(): string[] {
  const rows = getDb()
    .prepare(
      `SELECT DISTINCT TRIM(company) AS company FROM jobs
       WHERE company IS NOT NULL AND TRIM(company) <> ''
       ORDER BY company COLLATE NOCASE`,
    )
    .all() as Array<{ company: string }>;
  return rows.map((r) => r.company);
}

/** Places the classifier has actually reported, for the location lists. */
export function knownLocations(): string[] {
  const rows = getDb()
    .prepare(`SELECT locations FROM jobs WHERE locations IS NOT NULL AND locations <> ''`)
    .all() as Array<{ locations: string }>;
  const seen = new Set<string>();
  for (const row of rows) {
    try {
      for (const place of JSON.parse(row.locations) as string[]) {
        const trimmed = place.trim();
        if (trimmed) seen.add(trimmed);
      }
    } catch {
      // A row written before the column held JSON; the gazetteer still covers it.
    }
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}
