import { describe, it, expect } from 'vitest';

import type { Job, JobCounts } from '#src/api.js';
import { applyEvent, countOf, isFresh, matchesFilter, type JobPages } from '#src/list.js';

const job = (id: number, over: Partial<Job> = {}): Job => ({
  id,
  status: 'passed',
  reason: null,
  site: 'example',
  url: `https://example.com/${id}`,
  urls: [`https://example.com/${id}`],
  title: `job ${id}`,
  company: null,
  posted: null,
  locations: null,
  createdAt: 1_000_000,
  classifiedAt: null,
  ghost: null,
  ...over,
});

const GHOST: Job['ghost'] = { verdict: 'ghost', signals: [{ id: 'stale', detail: '45 days' }] };
const CLEAR: Job['ghost'] = { verdict: 'clear', signals: [] };

/** One page per array of ids; the last page's `next` says whether more remain. */
const pages = (...ofIds: number[][]): JobPages => ({
  pages: ofIds.map((ids, i) => ({
    items: ids.map((id) => job(id)),
    next: i === ofIds.length - 1 ? null : (ids.at(-1) ?? null),
  })),
  pageParams: ofIds.map((_, i) => (i === 0 ? undefined : ofIds[i - 1].at(-1))),
});

/** Same as `pages`, with more still to fetch after the last one. */
const partial = (...ofIds: number[][]): JobPages => {
  const data = pages(...ofIds);
  const last = data.pages.at(-1)!;
  last.next = last.items.at(-1)?.id ?? null;
  return data;
};

const upsert = (j: Job) => ({ type: 'upsert', job: j }) as const;
const ids = (data: JobPages) => data.pages.map((p) => p.items.map((j) => j.id));
const cursors = (data: JobPages) => data.pages.map((p) => p.next);

describe('a pushed event', () => {
  // The offset bug: rows arriving at the head used to shift every later page.
  it('adds a new row to the first page without moving any page cursor', () => {
    const loaded = partial([30, 20], [19, 10]);
    const patched = applyEvent(loaded, upsert(job(31)), 'all', false);

    expect(ids(patched)).toEqual([
      [31, 30, 20],
      [19, 10],
    ]);
    expect(cursors(patched)).toEqual(cursors(loaded));
  });

  it('holds back a row older than the last page, which paging will carry', () => {
    const loaded = partial([30, 20]);
    expect(applyEvent(loaded, upsert(job(5)), 'all', false)).toBe(loaded);
  });

  it('adds an older row once the whole list is loaded', () => {
    const loaded = pages([30, 20]);
    expect(ids(applyEvent(loaded, upsert(job(5)), 'all', false))).toEqual([[30, 20, 5]]);
  });

  it('replaces a row where it sits rather than doubling it', () => {
    const loaded = pages([30, 20], [19, 10]);
    const patched = applyEvent(loaded, upsert(job(10, { status: 'geo' })), 'all', false);

    expect(ids(patched)).toEqual([
      [30, 20],
      [19, 10],
    ]);
    expect(patched.pages[1].items[1].status).toBe('geo');
  });

  it('removes a merged row from the page holding it', () => {
    const loaded = pages([30, 20], [19, 10]);
    expect(ids(applyEvent(loaded, { type: 'remove', id: 19 }, 'all', false))).toEqual([
      [30, 20],
      [10],
    ]);
  });

  it('leaves the pages untouched when the removed row was never loaded', () => {
    const loaded = pages([30, 20]);
    expect(applyEvent(loaded, { type: 'remove', id: 99 }, 'all', false)).toBe(loaded);
  });

  it('drops a row the tab no longer holds after a verdict', () => {
    const loaded: JobPages = {
      pages: [{ items: [job(30, { status: 'pending' })], next: null }],
      pageParams: [undefined],
    };
    const patched = applyEvent(loaded, upsert(job(30, { status: 'passed' })), 'pending', false);
    expect(ids(patched)).toEqual([[]]);
  });

  it('adds nothing while a search narrows the list', () => {
    const loaded = pages([30]);
    expect(applyEvent(loaded, upsert(job(31)), 'all', true)).toBe(loaded);
  });

  it('has nothing to patch before the first page arrives', () => {
    const empty: JobPages = { pages: [], pageParams: [] };
    expect(applyEvent(empty, upsert(job(31)), 'all', false)).toBe(empty);
  });
});

describe('the ghost tab', () => {
  // Not a status: a likely ghost stays in its own status tab as well.
  it('holds a likely ghost whatever its status', () => {
    const dropped = job(1, { status: 'dropped', ghost: GHOST });
    expect(matchesFilter(dropped, 'ghost')).toBe(true);
    expect(matchesFilter(dropped, 'dropped')).toBe(true);
    expect(matchesFilter(job(2, { ghost: CLEAR }), 'ghost')).toBe(false);
    expect(matchesFilter(job(3), 'ghost')).toBe(false);
  });

  it('lets a row go once its verdict clears', () => {
    const loaded: JobPages = {
      pages: [{ items: [job(30, { ghost: GHOST })], next: null }],
      pageParams: [undefined],
    };
    expect(ids(applyEvent(loaded, upsert(job(30, { ghost: CLEAR })), 'ghost', false))).toEqual([
      [],
    ]);
  });
});

describe('a tab count', () => {
  const counts: JobCounts = {
    pending: 1,
    processing: 2,
    passed: 3,
    dropped: 4,
    geo: 5,
    failed: 6,
    ghost: 7,
  };

  // The ghosts are counted under their own statuses already.
  it('sums the tab statuses, every status for all, and never adds the ghost count to them', () => {
    expect(countOf(counts, 'all')).toBe(21);
    expect(countOf(counts, 'dropped')).toBe(10);
    expect(countOf(counts, 'ghost')).toBe(7);
  });
});

describe('the highlight window', () => {
  const now = 10 * 60_000;

  it('covers a row younger than the window', () => {
    expect(isFresh(job(1, { createdAt: now - 4 * 60_000 }), 5, now)).toBe(true);
  });

  it('stops exactly at the window, so a 5-minute row is not new at 5 minutes', () => {
    expect(isFresh(job(1, { createdAt: now - 5 * 60_000 }), 5, now)).toBe(false);
    expect(isFresh(job(1, { createdAt: now - 5 * 60_000 }), 10, now)).toBe(true);
  });
});
