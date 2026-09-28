import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from './config.js';
import { computeDescriptionSimhash } from './simhash.js';
import { canonicalUrl } from './url.js';

const SCHEMA_VERSION = 7;

const URLS_TABLE = `
CREATE TABLE IF NOT EXISTS urls (
  url TEXT PRIMARY KEY,
  simhash TEXT,
  last_seen_at INTEGER NOT NULL,
  job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE
);`;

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
${URLS_TABLE}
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
`;

const AUTO_VACUUM_INCREMENTAL = 2;

let _db: Database.Database | null = null;

/** Where the process database lives; the backup scripts read the same path. */
export const dbPath = (): string => path.join(config.dataDir, 'jobbot.db');

/** Open a database at `file` (':memory:' in tests) and make it the process's. */
export function openDb(file: string): Database.Database {
  closeDb();
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  if (file !== ':memory:') db.pragma('journal_mode = WAL');
  ensureAutoVacuum(db);
  migrate(db, file === ':memory:' ? null : path.dirname(file));
  db.pragma('foreign_keys = ON');
  _db = db;
  return db;
}

/** The process database, opened on first use at `<dataDir>/jobbot.db`. */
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

/**
 * v0 was run-based: only its URL record carries over. v1's `job_key` was a path guess
 * unrelated postings shared. v2's board JSON moves into `ats_boards`. v3 gains the ghost
 * verdict; v4 the second look; v5 a sibling's listings as data; v6 a print per distinct word.
 */
function migrate(db: Database.Database, dir: string | null): void {
  const version = db.pragma('user_version', { simple: true }) as number;
  if (version >= SCHEMA_VERSION) return;
  const hasRunLayout = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'runs'")
    .get();
  db.transaction(() => {
    if (hasRunLayout) {
      db.exec(URLS_TABLE);
      db.exec(
        'INSERT INTO urls (url, simhash, last_seen_at) SELECT url, simhash, last_seen_at FROM seen',
      );
      db.exec('DROP TABLE match_hooks; DROP TABLE jobs; DROP TABLE runs; DROP TABLE seen;');
    }
    db.exec(SCHEMA);
    if (version === 1) db.exec('DROP INDEX urls_job_key; ALTER TABLE urls DROP COLUMN job_key;');
    if (version < 3 && dir) importBoardsFile(db, path.join(dir, 'ats-boards.json'));
    if (version < 4) addGhostVerdict(db);
    if (version < 5) addRecheck(db);
    if (version < 6) addSiblingJobs(db);
    if (version < 7) retakePrints(db);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  })();
}

/** A table SCHEMA has just created carries the columns already. */
const hasColumn = (db: Database.Database, table: string, column: string): boolean =>
  (db.pragma(`table_info(${table})`) as Array<{ name: string }>).some((c) => c.name === column);

function addGhostVerdict(db: Database.Database): void {
  for (const column of ['ghost', 'ghost_signals']) {
    if (!hasColumn(db, 'jobs', column)) db.exec(`ALTER TABLE jobs ADD COLUMN ${column} TEXT`);
  }
  // The extension only ever read LinkedIn, and it now names the site as the fetcher does.
  db.prepare("UPDATE jobs SET site = 'www.linkedin.com' WHERE site = 'extension'").run();
}

/** The signals and weights changed with the second look, so every verdict is read again. */
function addRecheck(db: Database.Database): void {
  if (!hasColumn(db, 'jobs', 'rechecked_at')) {
    db.exec('ALTER TABLE jobs ADD COLUMN rechecked_at INTEGER');
  }
  db.exec('UPDATE jobs SET ghost = NULL, ghost_signals = NULL');
}

type StoredSignal = { id: string; detail?: string; count?: number; jobs?: unknown[] };

/** How v5 wrote each of a sibling's earlier listings, joined by ", ". */
const V5_LISTING = /^#(\d+) ([\s\S]+)$/;

/** Left as it was unless the text splits into as many listings as the signal counted. */
function withSiblingJobs(signal: StoredSignal): StoredSignal {
  if (signal.id !== 'sibling' || !signal.detail || signal.jobs) return signal;
  const listings = signal.detail.split(/, (?=#\d+ )/).map((part) => V5_LISTING.exec(part));
  if (listings.length !== (signal.count ?? 1)) return signal;
  const jobs = listings.map((m) => (m ? { id: Number(m[1]), title: m[2] } : null));
  return jobs.every(Boolean) ? { ...signal, jobs } : signal;
}

/**
 * A sibling's earlier listings, as data the job page links. Read out of the stored text,
 * not assessed again: that would drop the second look's closures, stored nowhere else.
 */
function addSiblingJobs(db: Database.Database): void {
  const rows = db
    .prepare(`SELECT id, ghost_signals FROM jobs WHERE ghost_signals LIKE '%"sibling"%'`)
    .all() as Array<{ id: number; ghost_signals: string }>;
  const update = db.prepare('UPDATE jobs SET ghost_signals = ? WHERE id = ?');
  for (const row of rows) {
    const signals = JSON.parse(row.ghost_signals) as StoredSignal[];
    update.run(JSON.stringify(signals.map(withSiblingJobs)), row.id);
  }
}

interface PrintedJob {
  id: number;
  url: string | null;
  resolvedUrl: string | null;
  title: string | null;
  description: string | null;
}

/** The URL the classifier printed a job's page on, and the print it takes of it now. */
function computeOwnPrint(job: PrintedJob): { url: string; simhash: string } | null {
  const landed = job.resolvedUrl || job.url;
  if (!landed || !job.description) return null;
  const simhash = computeDescriptionSimhash(job.title || landed, job.description);
  return { url: canonicalUrl(landed), simhash };
}

/**
 * v6 prints counted every word, so they and v7's measure different things. A job's own print
 * is taken again from its description; one with no text on record (a merged copy, an import) goes.
 */
function retakePrints(db: Database.Database): void {
  const printed = new Set(
    db.prepare('SELECT url FROM urls WHERE simhash IS NOT NULL').pluck().all() as string[],
  );
  // The page text is the bulk of a facts blob; SQLite hands over only the fields a print reads.
  const jobs = db
    .prepare(
      `SELECT id, json_extract(facts, '$.url') AS url,
         json_extract(facts, '$.resolvedUrl') AS resolvedUrl,
         json_extract(facts, '$.title') AS title,
         json_extract(facts, '$.description') AS description
       FROM jobs WHERE id IN (SELECT job_id FROM urls WHERE simhash IS NOT NULL)`,
    )
    .all() as PrintedJob[];
  db.exec('UPDATE urls SET simhash = NULL');
  const setPrint = db.prepare('UPDATE urls SET simhash = ? WHERE url = ? AND job_id = ?');
  for (const job of jobs) {
    const print = computeOwnPrint(job);
    if (print && printed.has(print.url)) setPrint.run(print.simhash, print.url, job.id);
  }
}

type BoardsFile = { boards?: unknown[] } | null;
type RawBoard = Partial<Record<'provider' | 'token' | 'lastPolledAt' | 'misses' | 'etag', unknown>>;

/** The registry as the fetcher wrote it: rows it can read go in, anything else is skipped. */
function importBoardsFile(db: Database.Database, file: string): void {
  if (!fs.existsSync(file)) return;
  let boards: unknown[];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as BoardsFile;
    boards = Array.isArray(parsed?.boards) ? parsed.boards : [];
  } catch {
    return;
  }
  const insert = db.prepare(
    `INSERT OR IGNORE INTO ats_boards (provider, token, last_polled_at, misses, etag)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const raw of boards) {
    const b = raw as RawBoard | null;
    if (typeof b?.provider !== 'string' || typeof b.token !== 'string') continue;
    const etag = typeof b.etag === 'string' ? b.etag : null;
    insert.run(b.provider, b.token, Number(b.lastPolledAt) || 0, Number(b.misses) || 0, etag);
  }
}
