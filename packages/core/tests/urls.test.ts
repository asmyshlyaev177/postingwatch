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
import { filterLinks, releaseLinkClaims, submitJob } from '#src/jobs.js';
import {
  addUrl,
  findSimhashMatches,
  findUrl,
  knownUrls,
  LIST_PAGE_RECHECK_DAYS,
  listPageReadAt,
  moveUrls,
  pruneUrls,
  recordListPages,
  rememberSimhash,
  touchUrl,
  getSeenTtlDays,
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
  const nearest = (exceptJobId?: number) =>
    findSimhashMatches(HASH, exceptJobId).map(({ url, jobId, distance }) => ({
      url,
      jobId,
      distance,
    }));

  it('finds nothing in an empty record', () => {
    expect(findSimhashMatches(HASH)).toEqual([]);
  });

  it('matches within the threshold, nearest first, and not beyond it', () => {
    config.simhashThreshold = 6;
    const a = queued(A);
    const b = queued(B);
    rememberSimhash(A, flipBits(HASH, 4));
    rememberSimhash(B, flipBits(HASH, 2));
    expect(nearest()).toEqual([
      { url: B, jobId: b, distance: 2 },
      { url: A, jobId: a, distance: 4 },
    ]);
    rememberSimhash(B, flipBits(HASH, 7));
    expect(nearest()).toEqual([{ url: A, jobId: a, distance: 4 }]);
  });

  it("skips the job's own addresses and reports no job for an imported one", () => {
    const a = queued(A);
    rememberSimhash(A, HASH);
    expect(nearest(a)).toEqual([]);
    importUrl(B, HASH);
    expect(findSimhashMatches(HASH, a)).toEqual([
      { url: B, jobId: null, distance: 0, status: null, reason: null },
    ]);
  });

  it('carries the verdict of the job behind each address', () => {
    const a = queued(A);
    rememberSimhash(A, HASH);
    getDb()
      .prepare('UPDATE jobs SET status = ?, reason = ? WHERE id = ?')
      .run('dropped', 'not-allowed-location', a);
    expect(findSimhashMatches(HASH)).toMatchObject([
      { url: A, status: 'dropped', reason: 'not-allowed-location' },
    ]);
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
  const ttl = getSeenTtlDays() * DAY;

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

// A list page the sweep read: never a job, and skipped by the link check until it is due again.
describe('list pages', () => {
  const ttl = getSeenTtlDays() * DAY;
  const recheck = LIST_PAGE_RECHECK_DAYS * DAY;
  const unseenAt = (now: number, urls = [A]): string[] => {
    const { unseen } = filterLinks(urls, now);
    releaseLinkClaims();
    return unseen;
  };

  // Three days, written out so a change to the constant fails here.
  it('is seen for three days after its read, then new again', () => {
    recordListPages([A], 1);
    expect(unseenAt(1 + 3 * DAY - 1)).toEqual([]);
    expect(unseenAt(1 + 3 * DAY)).toEqual([A]);
  });

  it('is recorded under its canonical form, a query-string variant included', () => {
    recordListPages([`${A}?utm_source=g`], 1);
    expect(unseenAt(2)).toEqual([]);
    expect(knownUrls(2)).toEqual([A]);
  });

  it('counts the interval from the latest read', () => {
    recordListPages([A], 1);
    recordListPages([A], 1 + recheck);
    expect(unseenAt(1 + 2 * recheck - 1)).toEqual([]);
    expect(unseenAt(1 + 2 * recheck)).toEqual([A]);
  });

  // The sweep pages a query on while it brings links the store does not hold.
  it('is a known URL while it is skipped, and not once it is due again', () => {
    recordListPages([B], 1);
    expect(knownUrls(1 + recheck - 1)).toEqual([B]);
    expect(knownUrls(1 + recheck)).toEqual([]);
  });

  it('leaves a URL on record to the urls table, which keeps it seen and listed', () => {
    const r = submitJob({ url: A, site: 'example', text: 'React' }, 1);
    recordListPages([A], 1);
    expect(unseenAt(1 + recheck)).toEqual([]);
    // Listed again at 1 + recheck, so a prune that forgets URLs not listed since then keeps it.
    pruneUrls(1 + recheck + ttl - 1);
    expect(findUrl(A)?.jobId).toBe(r.id);
  });

  it('is forgotten by pruneUrls once older than the seen TTL', () => {
    recordListPages([A], 1);
    recordListPages([B], ttl + 1);
    pruneUrls(ttl + 2);
    expect(listPageReadAt(A)).toBeNull();
    expect(listPageReadAt(B)).toBe(ttl + 1);
  });

  it('outlives a seen TTL shorter than the recheck interval until it is due again', () => {
    const original = config.seenTtlDays;
    config.seenTtlDays = 1;
    try {
      recordListPages([A], 1);
      pruneUrls(1 + recheck - 1);
      expect(unseenAt(1 + recheck - 1)).toEqual([]);
    } finally {
      config.seenTtlDays = original;
    }
  });
});

describe('the database file', () => {
  let dir: string;
  const originalDataDir = config.dataDir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-urls-'));
    config.dataDir = dir;
  });

  afterEach(() => {
    closeDb();
    config.dataDir = originalDataDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('runs with incremental auto-vacuum, on a new file and on one made without it', () => {
    const file = path.join(dir, 'postingwatch.db');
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
    openDb(path.join(dir, 'postingwatch.db'));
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
    const file = path.join(dir, 'postingwatch.db');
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

  // The live store was at v7 when work types became lists (2026-10-03).
  it('lists the work type of a version-7 file, leaving the other facts as they were', () => {
    const file = path.join(dir, 'postingwatch.db');
    openDb(file);
    const insert = getDb().prepare(
      "INSERT INTO jobs (status, site, url, facts, created_at) VALUES ('passed', 'x', ?, ?, 1)",
    );
    insert.run(
      A,
      JSON.stringify({ url: A, text: 'React', workType: 'hybrid', location: 'Dublin' }),
    );
    insert.run(B, JSON.stringify({ url: B, text: 'React' }));
    getDb().pragma('user_version = 7');
    closeDb();

    openDb(file);
    const facts = (
      getDb().prepare('SELECT facts FROM jobs ORDER BY id').all() as Array<{ facts: string }>
    ).map((row) => JSON.parse(row.facts) as Record<string, unknown>);
    expect(facts).toEqual([
      { url: A, text: 'React', location: 'Dublin', workTypes: ['hybrid'] },
      { url: B, text: 'React' },
    ]);
    expect(getDb().pragma('user_version', { simple: true })).toBe(10);
  });

  // Version 9 added list_pages; a version-8 store is the one in use on 2026-10-23.
  it('gives a version-8 file the list_pages table and leaves its rows as they were', () => {
    const file = path.join(dir, 'postingwatch.db');
    openDb(file);
    queued(A);
    getDb().exec('DROP TABLE list_pages');
    getDb().pragma('user_version = 8');
    closeDb();

    openDb(file);
    recordListPages([B], 1);
    expect(listPageReadAt(B)).toBe(1);
    expect(knownUrls()).toEqual([A]);
    expect(getDb().pragma('user_version', { simple: true })).toBe(10);
  });

  // Version 10 added the counts index; a version-9 store is the one in use on 2026-11-04.
  it('gives a version-9 file the counts index and leaves its rows as they were', () => {
    const file = path.join(dir, 'postingwatch.db');
    openDb(file);
    queued(A);
    getDb().exec('DROP INDEX jobs_counts');
    getDb().pragma('user_version = 9');
    closeDb();

    openDb(file);
    const indexes = getDb()
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'jobs'")
      .all() as Array<{ name: string }>;
    expect(indexes.map((i) => i.name)).toContain('jobs_counts');
    expect(knownUrls()).toEqual([A]);
    expect(getDb().pragma('user_version', { simple: true })).toBe(10);
  });

  it('refuses a file older than version 7 rather than reading it as the current one', () => {
    const file = path.join(dir, 'postingwatch.db');
    const old = new Database(file);
    old.pragma('user_version = 6');
    old.close();
    expect(() => openDb(file)).toThrow(/schema v6/);
  });

  it('refuses an unversioned file holding an old store, rather than taking it for a new one', () => {
    const file = path.join(dir, 'postingwatch.db');
    const old = new Database(file);
    old.exec('CREATE TABLE jobs (id INTEGER PRIMARY KEY, run_id INTEGER, url TEXT, status TEXT)');
    old.close();
    expect(() => openDb(file)).toThrow(/schema v0/);
  });

  it('creates the ghost columns with a new file', () => {
    openDb(path.join(dir, 'postingwatch.db'));
    expect(columnsOf('jobs').slice(-3)).toEqual(['ghost', 'ghost_signals', 'rechecked_at']);
  });
});
