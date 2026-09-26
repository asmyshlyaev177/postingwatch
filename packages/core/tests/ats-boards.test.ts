import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { listBoards, recordPolls, registerBoards } from '#src/ats-boards.js';
import { closeDb, getDb, openDb } from '#src/db.js';

const acme = { provider: 'lever', token: 'acme' };
const beta = { provider: 'greenhouse', token: 'beta' };
const unread = { lastPolledAt: 0, misses: 0, etag: null };

describe('the board registry', () => {
  beforeEach(() => openDb(':memory:'));
  afterEach(() => closeDb());

  it('registers boards once, unread, and says how many were new', () => {
    expect(registerBoards([acme, beta, acme])).toBe(2);
    expect(registerBoards([acme])).toBe(0);
    expect(listBoards()).toEqual([
      { ...beta, ...unread },
      { ...acme, ...unread },
    ]);
  });

  it('records how a read went and leaves the other boards alone', () => {
    registerBoards([acme, beta]);
    const read = { ...acme, lastPolledAt: 5, misses: 1, etag: 'W/"v1"' };
    recordPolls([read]);
    expect(listBoards()).toEqual([{ ...beta, ...unread }, read]);
    recordPolls([{ ...read, lastPolledAt: 9, misses: 0, etag: null }]);
    expect(listBoards()[1]).toEqual({ ...acme, lastPolledAt: 9, misses: 0, etag: null });
    // Registering a board on record never resets its reads.
    expect(registerBoards([acme])).toBe(0);
    expect(listBoards()[1]?.lastPolledAt).toBe(9);
  });
});

describe('moving the registry into the store', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-boards-'));
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const versionTwoFile = (name = 'jobbot.db'): string => {
    const file = path.join(dir, name);
    const db = new Database(file);
    db.exec(`
      CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT NOT NULL, reason TEXT,
        site TEXT NOT NULL, url TEXT NOT NULL, title TEXT, company TEXT, posted TEXT, locations TEXT,
        facts TEXT NOT NULL, created_at INTEGER NOT NULL, classified_at INTEGER, notified_at INTEGER);
      CREATE TABLE urls (url TEXT PRIMARY KEY, simhash TEXT, last_seen_at INTEGER NOT NULL,
        job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE);
      PRAGMA user_version = 2;
    `);
    db.close();
    return file;
  };
  const registryFile = (boards: unknown[]): void =>
    fs.writeFileSync(path.join(dir, 'ats-boards.json'), JSON.stringify({ boards }));

  it('reads ats-boards.json beside a version-2 file once, then leaves it alone', () => {
    const file = versionTwoFile();
    registryFile([
      { provider: 'lever', token: 'acme', lastPolledAt: 5, misses: 1, etag: 'W/"v1"' },
      { provider: 'greenhouse', token: 'beta', lastPolledAt: 0, misses: 0 },
      { provider: 'bogus' },
    ]);
    openDb(file);
    expect(getDb().pragma('user_version', { simple: true })).toBe(6);
    expect(listBoards()).toEqual([
      { ...beta, ...unread },
      { ...acme, lastPolledAt: 5, misses: 1, etag: 'W/"v1"' },
    ]);

    registryFile([{ provider: 'lever', token: 'late' }]);
    closeDb();
    openDb(file);
    expect(listBoards()).toHaveLength(2);
  });

  it('starts with an empty registry when the file is missing or unreadable', () => {
    openDb(versionTwoFile());
    expect(listBoards()).toEqual([]);
    closeDb();
    fs.writeFileSync(path.join(dir, 'ats-boards.json'), 'not json }{');
    openDb(versionTwoFile('other.db'));
    expect(listBoards()).toEqual([]);
  });
});
