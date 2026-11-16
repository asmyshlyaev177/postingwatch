import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { stamp } from './backup.js';
import { config } from './config.js';
import { canonicalUrl } from './url.js';

const SCHEMA_VERSION = 12;
// Only the one store in use is carried forward: anything older than v7 is refused at open.
const OLDEST_VERSION = 7;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL,
  reason TEXT,
  site TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT,
  company TEXT,
  posted TEXT,
  locations TEXT,
  facts TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  classified_at INTEGER,
  notified_at INTEGER,
  ghost TEXT,
  ghost_signals TEXT,
  rechecked_at INTEGER
);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status, id);
-- created_at and ghost sit after the facts blob, so a filter on them read every row's overflow pages:
-- a count over a week's window took 140 ms, and 0.7 ms answered from jobs_counts (2026-11-04).
CREATE INDEX IF NOT EXISTS jobs_counts ON jobs(status, ghost, created_at);
CREATE TABLE IF NOT EXISTS urls (
  url TEXT PRIMARY KEY,
  simhash TEXT,
  last_seen_at INTEGER NOT NULL,
  job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS urls_job ON urls(job_id);
CREATE INDEX IF NOT EXISTS urls_recency ON urls(last_seen_at);
CREATE TABLE IF NOT EXISTS ats_boards (
  provider TEXT NOT NULL,
  token TEXT NOT NULL,
  last_polled_at INTEGER NOT NULL DEFAULT 0,
  misses INTEGER NOT NULL DEFAULT 0,
  etag TEXT,
  PRIMARY KEY (provider, token)
);
CREATE TABLE IF NOT EXISTS list_pages (
  url TEXT PRIMARY KEY,
  read_at INTEGER NOT NULL
);
`;

const AUTO_VACUUM_INCREMENTAL = 2;

let _db: Database.Database | null = null;

/** Where the process database lives; the backup scripts read the same path. */
export const dbPath = (): string => path.join(config.dataDir, 'postingwatch.db');

/** Open a database at `file` (':memory:' in tests) and make it the process's. */
export function openDb(file: string): Database.Database {
  closeDb();
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  if (file !== ':memory:') db.pragma('journal_mode = WAL');
  ensureAutoVacuum(db);
  migrate(db);
  db.pragma('foreign_keys = ON');
  _db = db;
  return db;
}

/** The process database, opened on first use at `<dataDir>/postingwatch.db`. */
export function getDb(): Database.Database {
  return _db ?? openDb(dbPath());
}

/**
 * INCREMENTAL lets the file give pages back on request rather than every commit.
 * The setting lives in the header, so an existing file needs the one rebuild.
 */
function ensureAutoVacuum(db: Database.Database): void {
  if (db.pragma('auto_vacuum', { simple: true }) === AUTO_VACUUM_INCREMENTAL) return;
  db.pragma('auto_vacuum = INCREMENTAL');
  db.exec('VACUUM');
}

/** Hand the free pages back to the filesystem; returns how many went. */
export function reclaimFreePages(): number {
  const db = getDb();
  const before = db.pragma('freelist_count', { simple: true }) as number;
  db.pragma('incremental_vacuum');
  return before - (db.pragma('freelist_count', { simple: true }) as number);
}

export interface DiskBytes {
  file: number;
  wal: number;
}

const sizeOf = (file: string): number => fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;

/**
 * Rebuild the file compact. In WAL mode VACUUM writes every page to the WAL, and while another
 * process holds the file open no close empties it, so the WAL is truncated here.
 */
function vacuumDb(db: Database.Database): { before: DiskBytes; after: DiskBytes } {
  const measure = (): DiskBytes => ({ file: sizeOf(db.name), wal: sizeOf(`${db.name}-wal`) });
  const before = measure();
  db.exec('VACUUM');
  db.pragma('wal_checkpoint(TRUNCATE)');
  return { before, after: measure() };
}

/** A vacuum when the last one recorded is `maxAgeMs` old, or none is; null when one is recent enough. */
export function vacuumIfDue(
  maxAgeMs: number,
  now = Date.now(),
): { before: DiskBytes; after: DiskBytes } | null {
  const db = getDb();
  // SQLite keeps no time of its last VACUUM, so it is written beside the file, after one succeeds.
  const record = `${db.name}.vacuumed-at`;
  const age = now - (fs.existsSync(record) ? Date.parse(fs.readFileSync(record, 'utf8')) : NaN);
  // NaN (none, or unreadable) and a time ahead of the clock both read as due.
  if (age >= 0 && age < maxAgeMs) return null;
  const result = vacuumDb(db);
  fs.writeFileSync(`${record}.part`, new Date(now).toISOString());
  fs.renameSync(`${record}.part`, record);
  return result;
}

export function closeDb(): void {
  _db?.close();
  _db = null;
}

/** An empty file is new; v7 to v11 are carried forward, v7 with its work types listed, all re-keyed and merged. */
function migrate(db: Database.Database): void {
  const version = db.pragma('user_version', { simple: true }) as number;
  if (version >= SCHEMA_VERSION) return;
  // The first stores set no version: one holding jobs is older than v7, never a new file.
  const isNew = version === 0 && !hasJobsTable(db);
  if (!isNew && version < OLDEST_VERSION) {
    throw new Error(
      `postingwatch.db is at schema v${version}; this build opens v${OLDEST_VERSION} and later`,
    );
  }
  if (!isNew && !db.memory) backUpBeforeMigrating(db);
  db.transaction(() => {
    db.exec(SCHEMA);
    if (version === 7) listWorkTypes(db);
    if (!isNew) {
      rekeyUrls(db);
      rekeyListPages(db);
      mergeCopiesByOwnAddress(db);
    }
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  })();
}

/**
 * The daily copy runs after the start-up prune, so it can be a day old when a migration deletes rows.
 * VACUUM INTO cannot run inside a transaction; the name keeps it out of the daily rotation.
 */
function backUpBeforeMigrating(db: Database.Database): void {
  const dir = path.join(path.dirname(db.name), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `postingwatch-before-v${SCHEMA_VERSION}-${stamp()}.db`);
  // Written aside and renamed: a crash mid-copy never leaves a partial file under a backup's name.
  const part = `${target}.part`;
  fs.rmSync(part, { force: true });
  db.exec(`VACUUM INTO '${part.replace(/'/g, "''")}'`);
  fs.renameSync(part, target);
}

const hasJobsTable = (db: Database.Database): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'jobs'").get() !==
  undefined;

/** A posting states several arrangements now ("Onsite or remote"); a stored one is a list of one. */
function listWorkTypes(db: Database.Database): void {
  db.exec(`UPDATE jobs SET facts = json_set(json_remove(facts, '$.workType'), '$.workTypes',
             json_array(json_extract(facts, '$.workType')))
           WHERE json_type(facts, '$.workType') = 'text'`);
}

type KeyedRow = { url: string };

function groupByKey<R extends KeyedRow>(rows: R[]): Map<string, R[]> {
  const groups = new Map<string, R[]>();
  for (const row of rows) {
    const key = canonicalUrl(row.url);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

/** A group already one row at its key is left alone, so a second run writes nothing. */
const isSettled = (key: string, group: KeyedRow[]): boolean =>
  group.length === 1 && group[0].url === key;

type UrlRow = KeyedRow & { job_id: number | null; simhash: string | null; last_seen_at: number };

/**
 * v11 keys a LinkedIn posting by its id (3,877 ids under several keys on the live store, 2026-11-05).
 * Each key keeps one row: the first by having a job, sitting at the key, job id, URL; other jobs merge in.
 */
function rekeyUrls(db: Database.Database): void {
  const rows = db.prepare('SELECT url, job_id, simhash, last_seen_at FROM urls').all() as UrlRow[];
  // Rows read before a merge still name the merged job; this follows them to the job that took them.
  const mergedInto = new Map<number, number>();
  const jobOf = (row: UrlRow): number | null => {
    let id = row.job_id;
    while (id !== null && mergedInto.has(id)) id = mergedInto.get(id) ?? null;
    return id;
  };
  const byKeep = (key: string) => (a: UrlRow, b: UrlRow) =>
    Number(jobOf(a) === null) - Number(jobOf(b) === null) ||
    Number(b.url === key) - Number(a.url === key) ||
    (jobOf(a) ?? 0) - (jobOf(b) ?? 0) ||
    a.url.localeCompare(b.url);
  const moveUrls = db.prepare('UPDATE urls SET job_id = ? WHERE job_id = ?');
  const deleteJob = db.prepare('DELETE FROM jobs WHERE id = ?');
  const remove = db.prepare('DELETE FROM urls WHERE url = ?');
  const insert = db.prepare(
    'INSERT INTO urls (url, simhash, last_seen_at, job_id) VALUES (?, ?, ?, ?)',
  );
  for (const [key, group] of groupByKey(rows)) {
    if (isSettled(key, group)) continue;
    const keptJob = jobOf(group.sort(byKeep(key))[0]);
    // As mergeJob does, minus the ghost signals: rejudgeGhosts judges the kept job again at API start.
    for (const other of new Set(group.map(jobOf))) {
      if (keptJob === null || other === null || other === keptJob) continue;
      moveUrls.run(keptJob, other);
      deleteJob.run(other);
      mergedInto.set(other, keptJob);
    }
    const simhash = group.find((r) => r.simhash !== null)?.simhash ?? null;
    const lastSeenAt = Math.max(...group.map((r) => r.last_seen_at));
    for (const row of group) remove.run(row.url);
    insert.run(key, simhash, lastSeenAt, keptJob);
  }
}

/** A list page read under two spellings counts from its latest read. */
function rekeyListPages(db: Database.Database): void {
  type PageRow = KeyedRow & { read_at: number };
  const rows = db.prepare('SELECT url, read_at FROM list_pages').all() as PageRow[];
  const remove = db.prepare('DELETE FROM list_pages WHERE url = ?');
  const insert = db.prepare('INSERT INTO list_pages (url, read_at) VALUES (?, ?)');
  for (const [key, group] of groupByKey(rows)) {
    if (isSettled(key, group)) continue;
    for (const row of group) remove.run(row.url);
    insert.run(key, Math.max(...group.map((r) => r.read_at)));
  }
}

/**
 * One address, one job: a job whose own address keys to another job is that job's copy. v11 as first
 * shipped re-keyed without merging and left 71 such LinkedIn jobs on the live store (2026-11-05).
 */
function mergeCopiesByOwnAddress(db: Database.Database): void {
  const jobs = db.prepare('SELECT id, url FROM jobs').all() as { id: number; url: string }[];
  const holderOf = db.prepare('SELECT job_id FROM urls WHERE url = ?');
  const moveUrls = db.prepare('UPDATE urls SET job_id = ? WHERE job_id = ?');
  const deleteJob = db.prepare('DELETE FROM jobs WHERE id = ?');
  for (const job of jobs) {
    // Asked per job: an earlier merge in this loop may have moved the key to another job.
    const holder = holderOf.get(canonicalUrl(job.url)) as { job_id: number | null } | undefined;
    if (!holder || holder.job_id === null || holder.job_id === job.id) continue;
    moveUrls.run(holder.job_id, job.id);
    deleteJob.run(job.id);
  }
}
