import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { listBoards, recordPolls, registerBoards } from '#src/ats-boards.js';
import { closeDb, openDb } from '#src/db.js';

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
