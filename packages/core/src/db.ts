import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from './config.js';

const SCHEMA_VERSION = 10;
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
export function vacuumDb(): { before: DiskBytes; after: DiskBytes } {
  const db = getDb();
  const measure = (): DiskBytes => ({ file: sizeOf(db.name), wal: sizeOf(`${db.name}-wal`) });
  const before = measure();
  db.exec('VACUUM');
  db.pragma('wal_checkpoint(TRUNCATE)');
  return { before, after: measure() };
}

export function closeDb(): void {
  _db?.close();
  _db = null;
}

/** An empty file is new; v7 to v9 are carried forward, v7 with its work types listed. */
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
  db.transaction(() => {
    db.exec(SCHEMA);
    if (version === 7) listWorkTypes(db);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  })();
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
