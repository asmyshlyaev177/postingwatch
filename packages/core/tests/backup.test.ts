import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

vi.mock('#src/debug.js', () => ({
  log: vi.fn(),
  logEvent: vi.fn(),
  withSite: (_s: string, fn: () => unknown) => fn(),
  newRunId: () => 'run',
}));

import {
  backupDb,
  backupIfDue,
  inspectDb,
  listArchives,
  restoreDb,
  shortfall,
} from '#src/backup.js';
import { config } from '#src/config.js';
import { closeDb, getDb, openDb } from '#src/db.js';
import { submitJob } from '#src/jobs.js';

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 8, 19, 12, 0, 0);

let dir: string;
let dbFile: string;
let backups: string;
const originalDataDir = config.dataDir;

const queued = (n: number): void => {
  const r = submitJob({
    url: `https://example.com/jobs/${1000 + n}`,
    site: 'example',
    text: 'React',
  });
  if (r.status !== 'queued') throw new Error(`expected queued, got ${r.status}`);
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-backup-'));
  config.dataDir = dir;
  dbFile = path.join(dir, 'postingwatch.db');
  backups = path.join(dir, 'backups');
  openDb(dbFile);
  queued(1);
  queued(2);
});

afterEach(() => {
  closeDb();
  config.dataDir = originalDataDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('backupDb', () => {
  it('takes a verified, compressed snapshot while the file is open, and rotates', async () => {
    const first = await backupDb({ source: dbFile, dir: backups, keep: 1, now: T0 });
    expect(first.archive).toBe(path.join(backups, 'postingwatch-20260919-120000.db.gz'));
    expect(first.inspection).toEqual({ integrity: 'ok', jobs: 2, urls: 2 });
    expect(first.kept).toBe(1);
    expect(fs.readdirSync(backups)).toEqual(['postingwatch-20260919-120000.db.gz']);

    queued(3);
    const second = await backupDb({ source: dbFile, dir: backups, keep: 1, now: T0 + HOUR });
    expect(second.inspection.jobs).toBe(3);
    expect(listArchives(backups)).toEqual([second.archive]);
  });

  it('keeps nothing of a run whose copy could not be taken', async () => {
    fs.writeFileSync(path.join(dir, 'garbage.db'), 'not a database');
    await expect(
      backupDb({ source: path.join(dir, 'garbage.db'), dir: backups }),
    ).rejects.toThrow();
    expect(fs.readdirSync(backups)).toEqual([]);
  });

  it('is due when nothing is archived or the newest archive is old enough', async () => {
    const due = (now: number) => backupIfDue({ source: dbFile, dir: backups, maxAgeMs: HOUR, now });
    expect(await due(T0)).not.toBeNull();
    expect(await due(T0 + HOUR - 1)).toBeNull();
    expect(await due(T0 + HOUR)).not.toBeNull();
    expect(listArchives(backups).map((f) => path.basename(f))).toEqual([
      'postingwatch-20260919-130000.db.gz',
      'postingwatch-20260919-120000.db.gz',
    ]);
  });
});

describe('shortfall', () => {
  const ok = { integrity: 'ok', jobs: 3, urls: 3 };

  it('accepts a copy holding at least the smaller of the counts around it', () => {
    expect(shortfall(ok, { jobs: 3, urls: 3 }, { jobs: 3, urls: 3 })).toBeNull();
    expect(shortfall(ok, { jobs: 4, urls: 4 }, { jobs: 3, urls: 3 })).toBeNull();
    expect(shortfall(ok, { jobs: 3, urls: 3 }, { jobs: 5, urls: 5 })).toBeNull();
  });

  it('names the table a truncated copy is short on, and a failed integrity check', () => {
    expect(shortfall(ok, { jobs: 4, urls: 4 }, { jobs: 4, urls: 4 })).toMatch(
      /^jobs: 3 in the copy, 4/,
    );
    expect(shortfall({ ...ok, urls: null }, ok, ok)).toMatch(/^urls: null/);
    expect(shortfall({ ...ok, integrity: 'row 3 missing' }, ok, ok)).toBe(
      'integrity_check: row 3 missing',
    );
  });
});

describe('restoreDb', () => {
  it('puts a verified archive in place and keeps what it replaced, WAL included', async () => {
    const { archive } = await backupDb({ source: dbFile, dir: backups, now: T0 });
    queued(3);
    closeDb();
    // A clean close takes the WAL with it; a writer that died leaves one behind.
    fs.writeFileSync(`${dbFile}-wal`, '');
    fs.writeFileSync(`${dbFile}-shm`, '');

    const { replaced, inspection } = await restoreDb({ archive, target: dbFile, now: T0 + HOUR });
    expect(inspection).toEqual({ integrity: 'ok', jobs: 2, urls: 2 });
    expect(replaced).toBe(`${dbFile}.replaced-20260919-130000`);
    expect(inspectDb(dbFile).jobs).toBe(2);
    expect(inspectDb(replaced).jobs).toBe(3);
    expect(fs.existsSync(`${dbFile}-wal`)).toBe(false);
    expect(fs.existsSync(`${replaced}-wal`)).toBe(true);
    expect(fs.existsSync(`${replaced}-shm`)).toBe(true);

    openDb(dbFile);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM jobs').get()).toEqual({ n: 2 });
  });

  it('refuses an archive that is not a database and leaves the target alone', async () => {
    const bad = path.join(backups, 'postingwatch-20260919-000000.db.gz');
    fs.mkdirSync(backups, { recursive: true });
    fs.writeFileSync(bad, gzipSync('not a database'));
    closeDb();
    await expect(restoreDb({ archive: bad, target: dbFile })).rejects.toThrow(
      /failed verification/,
    );
    expect(inspectDb(dbFile).jobs).toBe(2);
    expect(fs.readdirSync(dir).filter((n) => n.startsWith('restore-'))).toEqual([]);
  });
});
