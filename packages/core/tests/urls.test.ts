import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

vi.mock('#src/debug.js', () => ({
  log: vi.fn(),
  logEvent: vi.fn(),
  withSite: (_s: string, fn: () => unknown) => fn(),
  newRunId: () => 'run',
}));

import { config } from '#src/config.js';
import { closeDb, getDb, openDb, reclaimFreePages, vacuumDb } from '#src/db.js';
import { submitJob } from '#src/jobs.js';
import { computeDescriptionSimhash } from '#src/simhash.js';
import {
  addUrl,
  findSimhashDuplicate,
  findUrl,
  knownUrls,
  moveUrls,
  pruneUrls,
  rememberSimhash,
  touchUrl,
} from '#src/urls.js';

const A = 'https://example.com/jobs/1001';
const B = 'https://example.com/jobs/1002';
const HASH = 'ab'.repeat(16);
const DAY = 86_400_000;

const queued = (url: string): number => {
  const r = submitJob({ url, site: 'example', text: 'React' });
  if (r.status !== 'queued') throw new Error(`expected queued, got ${r.status}`);
  return r.id;
};
const importUrl = (url: string, simhash: string | null = null): void => {
  getDb()
    .prepare('INSERT INTO urls (url, simhash, last_seen_at) VALUES (?, ?, 1)')
    .run(url, simhash);
};
const columnsOf = (table: string): string[] =>
  (getDb().pragma(`table_info(${table})`) as Array<{ name: string }>).map((c) => c.name);
const indexesOf = (table: string): string[] =>
  (
    getDb()
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?")
      .all(table) as Array<{ name: string }>
  ).map((i) => i.name);
const flipBits = (hex: string, n: number): string => {
  const v = BigInt(`0x${hex}`) ^ ((1n << BigInt(n)) - 1n);
  return v.toString(16).padStart(32, '0');
};

beforeEach(() => {
  openDb(':memory:');
  vi.clearAllMocks();
});

afterEach(() => closeDb());

describe('findUrl', () => {
  it('is null for a URL that was never recorded', () => {
    expect(findUrl(A)).toBeNull();
  });

  it('matches the canonical form, whatever query string the URL carries', () => {
    const id = queued(A);
    expect(findUrl(`${A}?utm_source=x`)).toEqual({ url: A, jobId: id });
  });

  it('does not guess from an id in the path: another shape of the same job is a new URL', () => {
    queued(A);
    expect(findUrl('https://example.com/careers/1001-senior-dev')).toBeNull();
  });

  it('reports no job for an imported URL', () => {
    importUrl(A);
    expect(findUrl(A)).toEqual({ url: A, jobId: null });
  });
});

describe('addUrl', () => {
  it('ties a new URL to the job and leaves one already tied alone', () => {
    const a = queued(A);
    const b = queued(B);
    addUrl(A, b);
    addUrl('https://other.test/x', b);
    expect(findUrl(A)?.jobId).toBe(a);
    expect(findUrl('https://other.test/x')?.jobId).toBe(b);
  });

  it('adopts an imported URL that has no job', () => {
    importUrl(A);
    const b = queued(B);
    addUrl(A, b);
    expect(findUrl(A)?.jobId).toBe(b);
  });
});

describe('simhash dedup', () => {
  it('finds nothing in an empty record', () => {
    expect(findSimhashDuplicate(HASH)).toBeNull();
  });

  it('matches within the threshold, nearest first, and not beyond it', () => {
    config.simhashTreshold = 6;
    const a = queued(A);
    const b = queued(B);
    rememberSimhash(A, flipBits(HASH, 4));
    rememberSimhash(B, flipBits(HASH, 2));
    expect(findSimhashDuplicate(HASH)).toEqual({ url: B, jobId: b, distance: 2 });
    rememberSimhash(B, flipBits(HASH, 7));
    expect(findSimhashDuplicate(HASH)).toEqual({ url: A, jobId: a, distance: 4 });
  });

  it("skips the job's own addresses and reports no job for an imported one", () => {
    const a = queued(A);
    rememberSimhash(A, HASH);
    expect(findSimhashDuplicate(HASH, a)).toBeNull();
    importUrl(B, HASH);
    expect(findSimhashDuplicate(HASH, a)).toEqual({ url: B, jobId: null, distance: 0 });
  });

  it('puts a URL on record when fingerprinting one that was not', () => {
    rememberSimhash(`${A}?x=1`, HASH);
    expect(knownUrls()).toEqual([A]);
  });
});

describe('moveUrls', () => {
  it('hands every address of one job to another', () => {
    const a = queued(A);
    const b = queued(B);
    addUrl('https://other.test/b', b);
    moveUrls(b, a);
    expect(findUrl(B)?.jobId).toBe(a);
    expect(findUrl('https://other.test/b')?.jobId).toBe(a);
  });
});

describe('pruneUrls', () => {
  const ttl = config.seenTtlDays * DAY;

  it('forgets URLs past the TTL, and the jobs left with no address', () => {
    const a = queued(A);
    const b = queued(B);
    importUrl('https://legacy.test/1');
    getDb().prepare('UPDATE urls SET last_seen_at = ? WHERE url != ?').run(1, B);
    pruneUrls(ttl + 2);
    expect(knownUrls()).toEqual([B]);
    expect(getDb().prepare('SELECT id FROM jobs ORDER BY id').all()).toEqual([{ id: b }]);
    expect(findUrl(A)).toBeNull();
    expect(a).not.toBe(b);
  });

  it('keeps a job whose address was listed again', () => {
    const a = queued(A);
    getDb().prepare('UPDATE urls SET last_seen_at = 1').run();
    touchUrl(`${A}?ref=list`, ttl + 1);
    pruneUrls(ttl + 2);
    expect(findUrl(A)?.jobId).toBe(a);
  });
});

describe('the database file', () => {
  let dir: string;
  const originalDataDir = config.dataDir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-urls-'));
    config.dataDir = dir;
  });

  afterEach(() => {
    closeDb();
    config.dataDir = originalDataDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('runs with incremental auto-vacuum, on a new file and on one made without it', () => {
    const file = path.join(dir, 'jobbot.db');
    openDb(file);
    expect(getDb().pragma('auto_vacuum', { simple: true })).toBe(2);
    queued(A);
    closeDb();

    const plain = path.join(dir, 'plain.db');
    const old = new Database(plain);
    old.exec('CREATE TABLE t (x)');
    expect(old.pragma('auto_vacuum', { simple: true })).toBe(0);
    old.close();
    openDb(plain);
    expect(getDb().pragma('auto_vacuum', { simple: true })).toBe(2);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 0 });
  });

  it('hands freed pages back on request, not on every commit', () => {
    openDb(path.join(dir, 'jobbot.db'));
    const db = getDb();
    const insert = db.prepare('INSERT INTO urls (url, last_seen_at) VALUES (?, 1)');
    db.transaction(() => {
      for (let i = 0; i < 2000; i++) insert.run(`https://bulk.test/jobs/${i}/${'x'.repeat(200)}`);
    })();
    db.prepare('DELETE FROM urls').run();
    const freed = db.pragma('freelist_count', { simple: true }) as number;
    expect(freed).toBeGreaterThan(0);
    expect(reclaimFreePages()).toBe(freed);
    expect(db.pragma('freelist_count', { simple: true })).toBe(0);
  });

  it('vacuums into a smaller file and leaves no WAL behind while another process holds it open', () => {
    const file = path.join(dir, 'jobbot.db');
    openDb(file);
    const db = getDb();
    const insert = db.prepare('INSERT INTO urls (url, last_seen_at) VALUES (?, 1)');
    db.transaction(() => {
      for (let i = 0; i < 2000; i++) insert.run(`https://bulk.test/jobs/${i}/${'x'.repeat(200)}`);
    })();
    // Every other row: half-empty pages, which no free-page count sees and only a rebuild packs.
    db.prepare('DELETE FROM urls WHERE rowid % 2 = 0').run();
    db.pragma('wal_checkpoint(TRUNCATE)');
    // The other API process: while it has the file open, no close empties the WAL.
    const other = new Database(file);
    try {
      const { before, after } = vacuumDb();
      expect(after.file).toBeLessThan(before.file);
      expect(after).toEqual({ file: fs.statSync(file).size, wal: 0 });
      expect(fs.statSync(`${file}-wal`).size).toBe(0);
      expect(other.prepare('SELECT COUNT(*) AS n FROM urls').get()).toEqual({ n: 1000 });
    } finally {
      other.close();
    }
  });

  it('carries the seen table of the run-based layout over as urls and drops the rest', () => {
    const file = path.join(dir, 'jobbot.db');
    const old = new Database(file);
    old.exec(`
      CREATE TABLE seen (url TEXT PRIMARY KEY, host TEXT NOT NULL, job_key TEXT, simhash TEXT,
        hits INTEGER NOT NULL DEFAULT 1, last_seen_at INTEGER NOT NULL);
      CREATE TABLE runs (id TEXT PRIMARY KEY, source TEXT NOT NULL, started_at INTEGER NOT NULL,
        finished_at INTEGER, duration_secs REAL, summary TEXT, reported_at INTEGER);
      CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id),
        url TEXT NOT NULL, status TEXT NOT NULL);
      CREATE TABLE match_hooks (url TEXT PRIMARY KEY, phrase TEXT NOT NULL, ts INTEGER NOT NULL);
      INSERT INTO seen VALUES ('${A}', 'example.com', 'example.com:1001', '${HASH}', 4, 9);
      INSERT INTO runs (id, source, started_at) VALUES ('r1', 'fetcher', 1);
    `);
    old.close();

    openDb(file);
    expect(findUrl(A)).toEqual({ url: A, jobId: null });
    // Its print has no text on record to be taken again from (v7).
    expect(findSimhashDuplicate(HASH)).toBeNull();
    const tables = getDb()
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual(['ats_boards', 'jobs', 'sqlite_sequence', 'urls']);
    expect(columnsOf('urls')).toEqual(['url', 'simhash', 'last_seen_at', 'job_id']);
    expect(getDb().pragma('user_version', { simple: true })).toBe(7);
    expect(queued(B)).toBeGreaterThan(0);
  });

  it('drops the job_key column and its index of a version-1 file, keeping the rows', () => {
    const file = path.join(dir, 'jobbot.db');
    const old = new Database(file);
    old.exec(`
      CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT NOT NULL, reason TEXT,
        site TEXT NOT NULL, url TEXT NOT NULL, title TEXT, company TEXT, posted TEXT, locations TEXT,
        facts TEXT NOT NULL, created_at INTEGER NOT NULL, classified_at INTEGER, notified_at INTEGER);
      CREATE TABLE urls (url TEXT PRIMARY KEY, job_key TEXT, simhash TEXT, last_seen_at INTEGER NOT NULL,
        job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE);
      CREATE INDEX urls_job_key ON urls(job_key);
      INSERT INTO jobs (id, status, site, url, facts, created_at) VALUES (7, 'passed', 'example', '${A}', '{}', 1);
      INSERT INTO urls VALUES ('${A}', 'example.com:1001', '${HASH}', 9, 7);
      PRAGMA user_version = 1;
    `);
    old.close();

    openDb(file);
    expect(columnsOf('urls')).toEqual(['url', 'simhash', 'last_seen_at', 'job_id']);
    expect(indexesOf('urls')).not.toContain('urls_job_key');
    expect(getDb().pragma('user_version', { simple: true })).toBe(7);
    expect(findUrl(A)).toEqual({ url: A, jobId: 7 });
    expect(findSimhashDuplicate(HASH)).toBeNull();
    expect(queued(B)).toBeGreaterThan(7);
  });

  // The extension only ever read LinkedIn, and built every URL on www.linkedin.com.
  it("gives a version-3 file the ghost columns, and the extension's rows LinkedIn's site", () => {
    const file = path.join(dir, 'jobbot.db');
    const posting = 'https://www.linkedin.com/jobs/view/4470903584/';
    const old = new Database(file);
    old.exec(`
      CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT NOT NULL, reason TEXT,
        site TEXT NOT NULL, url TEXT NOT NULL, title TEXT, company TEXT, posted TEXT, locations TEXT,
        facts TEXT NOT NULL, created_at INTEGER NOT NULL, classified_at INTEGER, notified_at INTEGER);
      CREATE TABLE urls (url TEXT PRIMARY KEY, simhash TEXT, last_seen_at INTEGER NOT NULL,
        job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE);
      INSERT INTO jobs (id, status, site, url, facts, created_at)
        VALUES (7, 'passed', 'extension', '${posting}', '{"site":"extension"}', 1),
               (8, 'passed', 'example', '${A}', '{"site":"example"}', 1);
      PRAGMA user_version = 3;
    `);
    old.close();

    openDb(file);
    expect(getDb().pragma('user_version', { simple: true })).toBe(7);
    expect(columnsOf('jobs').slice(-3)).toEqual(['ghost', 'ghost_signals', 'rechecked_at']);
    expect(getDb().prepare('SELECT id, site, facts, ghost FROM jobs ORDER BY id').all()).toEqual([
      { id: 7, site: 'www.linkedin.com', facts: '{"site":"extension"}', ghost: null },
      { id: 8, site: 'example', facts: '{"site":"example"}', ghost: null },
    ]);
  });

  // The signals changed with the second look, so a verdict read under the old ones is stale.
  it('gives a version-4 file the second look, and reads every verdict again', () => {
    const file = path.join(dir, 'jobbot.db');
    const old = new Database(file);
    old.exec(`
      CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT NOT NULL, reason TEXT,
        site TEXT NOT NULL, url TEXT NOT NULL, title TEXT, company TEXT, posted TEXT, locations TEXT,
        facts TEXT NOT NULL, created_at INTEGER NOT NULL, classified_at INTEGER, notified_at INTEGER,
        ghost TEXT, ghost_signals TEXT);
      CREATE TABLE urls (url TEXT PRIMARY KEY, simhash TEXT, last_seen_at INTEGER NOT NULL,
        job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE);
      INSERT INTO jobs (id, status, site, url, facts, created_at, ghost, ghost_signals)
        VALUES (7, 'passed', 'example', '${A}', '{}', 1, 'ghost', '[{"id":"stale"}]');
      PRAGMA user_version = 4;
    `);
    old.close();

    openDb(file);
    expect(getDb().pragma('user_version', { simple: true })).toBe(7);
    expect(columnsOf('jobs').slice(-3)).toEqual(['ghost', 'ghost_signals', 'rechecked_at']);
    expect(
      getDb().prepare('SELECT id, ghost, ghost_signals, rechecked_at FROM jobs').all(),
    ).toEqual([{ id: 7, ghost: null, ghost_signals: null, rechecked_at: null }]);
  });

  // v5 kept a sibling's earlier listings only in its text, and the job page links them now.
  // Read back from that text, never assessed again: a second look's closure is kept nowhere else.
  it("gives a version-5 file's sibling signals their listings, and keeps every other signal", () => {
    const file = path.join(dir, 'jobbot.db');
    const signals = (list: object[]) => JSON.stringify(list);
    const closed = { id: 'closed', detail: 'within 1 hour of posting' };
    const relisted = {
      id: 'sibling',
      detail: '#3 React Developer, #5 React Developer, Senior',
      count: 2,
    };
    // One listing, by its count, that a title holding ", #12 " would split in two.
    const ambiguous = { id: 'sibling', detail: '#4 Engineer, #12 Team' };
    const old = new Database(file);
    old.exec(`
      CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT NOT NULL, reason TEXT,
        site TEXT NOT NULL, url TEXT NOT NULL, title TEXT, company TEXT, posted TEXT, locations TEXT,
        facts TEXT NOT NULL, created_at INTEGER NOT NULL, classified_at INTEGER, notified_at INTEGER,
        ghost TEXT, ghost_signals TEXT, rechecked_at INTEGER);
      CREATE TABLE urls (url TEXT PRIMARY KEY, simhash TEXT, last_seen_at INTEGER NOT NULL,
        job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE);
      PRAGMA user_version = 5;
    `);
    const insert = old.prepare(
      `INSERT INTO jobs (id, status, site, url, facts, created_at, ghost, ghost_signals)
       VALUES (?, 'passed', 'example', ?, '{}', 1, ?, ?)`,
    );
    insert.run(7, A, 'ghost', signals([closed, relisted]));
    insert.run(8, B, 'clear', signals([ambiguous]));
    insert.run(9, `${A}9`, 'clear', signals([{ id: 'template' }]));
    old.close();

    openDb(file);
    expect(getDb().pragma('user_version', { simple: true })).toBe(7);
    const rows = getDb()
      .prepare('SELECT id, ghost, ghost_signals FROM jobs ORDER BY id')
      .all() as Array<{
      id: number;
      ghost: string;
      ghost_signals: string;
    }>;
    expect(
      rows.map((row) => ({ ...row, ghost_signals: JSON.parse(row.ghost_signals) as unknown })),
    ).toEqual([
      {
        id: 7,
        ghost: 'ghost',
        ghost_signals: [
          closed,
          {
            ...relisted,
            jobs: [
              { id: 3, title: 'React Developer' },
              { id: 5, title: 'React Developer, Senior' },
            ],
          },
        ],
      },
      { id: 8, ghost: 'clear', ghost_signals: [ambiguous] },
      { id: 9, ghost: 'clear', ghost_signals: [{ id: 'template' }] },
    ]);
  });

  // v6 counted every word, so its prints and v7's measure different things. A print is taken
  // again from its job's description; one with no text on record goes.
  it("takes a version-6 file's prints again from each job's description", () => {
    const file = path.join(dir, 'jobbot.db');
    const [LANDED, MERGED, IMPORTED, UNTITLED, UNPRINTED] = [1003, 1004, 1005, 1006, 1007].map(
      (n) => `https://example.com/jobs/${n}`,
    );
    const description = `Build the merchant portal in **React** and TypeScript.\n\n${'- Own checkout end to end\n'.repeat(8)}`;
    const facts = (fields: object) => JSON.stringify({ site: 'example', text: 'x', ...fields });
    const old = new Database(file);
    old.exec(`
      CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT NOT NULL, reason TEXT,
        site TEXT NOT NULL, url TEXT NOT NULL, title TEXT, company TEXT, posted TEXT, locations TEXT,
        facts TEXT NOT NULL, created_at INTEGER NOT NULL, classified_at INTEGER, notified_at INTEGER,
        ghost TEXT, ghost_signals TEXT, rechecked_at INTEGER);
      CREATE TABLE urls (url TEXT PRIMARY KEY, simhash TEXT, last_seen_at INTEGER NOT NULL,
        job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE);
      PRAGMA user_version = 6;
    `);
    const insertJob = old.prepare(
      `INSERT INTO jobs (id, status, site, url, facts, created_at) VALUES (?, 'passed', 'example', ?, ?, 1)`,
    );
    insertJob.run(
      7,
      LANDED,
      facts({
        url: A,
        resolvedUrl: `${LANDED}?utm_source=feed`,
        title: 'Frontend Engineer',
        description,
      }),
    );
    insertJob.run(8, UNTITLED, facts({ url: UNTITLED, description }));
    insertJob.run(9, UNPRINTED, facts({ url: UNPRINTED, title: 'Frontend Engineer', description }));
    const insertUrl = old.prepare(
      'INSERT INTO urls (url, simhash, last_seen_at, job_id) VALUES (?, ?, 1, ?)',
    );
    insertUrl.run(A, null, 7);
    insertUrl.run(LANDED, HASH, 7);
    insertUrl.run(MERGED, HASH, 7);
    insertUrl.run(IMPORTED, HASH, null);
    insertUrl.run(UNTITLED, HASH, 8);
    insertUrl.run(UNPRINTED, null, 9);
    old.close();

    openDb(file);
    expect(getDb().pragma('user_version', { simple: true })).toBe(7);
    expect(getDb().prepare('SELECT url, simhash FROM urls ORDER BY url').all()).toEqual([
      { url: A, simhash: null },
      { url: LANDED, simhash: computeDescriptionSimhash('Frontend Engineer', description) },
      { url: MERGED, simhash: null },
      { url: IMPORTED, simhash: null },
      { url: UNTITLED, simhash: computeDescriptionSimhash(UNTITLED, description) },
      { url: UNPRINTED, simhash: null },
    ]);
  });

  it('creates the ghost columns with a new file', () => {
    openDb(path.join(dir, 'jobbot.db'));
    expect(columnsOf('jobs').slice(-3)).toEqual(['ghost', 'ghost_signals', 'rechecked_at']);
  });
});
