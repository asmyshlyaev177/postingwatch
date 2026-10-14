import { describe, it, expect, vi } from 'vitest';

// The rows the dashboards would be sent, by id; a missing id is a row pruned or merged since.
const rows = vi.hoisted(() => new Map<number, { id: number; title: string }>());
vi.mock('@postingwatch/core/jobs', () => ({
  getJob: (id: number) => rows.get(id) ?? null,
}));

import { settledEvents, upsertEvents } from '#src/events.js';
import type { JobRow } from '@postingwatch/core/jobs';

const row = (id: number) => {
  const r = { id, title: `job ${id}` };
  rows.set(id, r);
  return r;
};
const job = (id: number): JobRow => ({ id }) as JobRow;

describe('upsertEvents', () => {
  it("is the job's row as it is now", () => {
    const r = row(1);
    expect(upsertEvents(1)).toEqual([{ type: 'upsert', job: r }]);
  });

  it('is nothing for a job no longer on record', () => {
    expect(upsertEvents(404)).toEqual([]);
  });
});

describe('settledEvents', () => {
  it('re-sends the settled row', () => {
    const r = row(10);
    expect(settledEvents(job(10), { status: 'passed' })).toEqual([{ type: 'upsert', job: r }]);
  });

  it('re-sends the row alone when the worker reported no outcome', () => {
    const r = row(11);
    expect(settledEvents(job(11), null)).toEqual([{ type: 'upsert', job: r }]);
  });

  // A sibling the job named names it back, so its ghost verdict may have changed too.
  it('re-sends the siblings after the row, in the order named', () => {
    const r = row(20);
    const s1 = row(21);
    const s2 = row(22);
    expect(settledEvents(job(20), { status: 'passed', siblings: [22, 21] })).toEqual([
      { type: 'upsert', job: r },
      { type: 'upsert', job: s2 },
      { type: 'upsert', job: s1 },
    ]);
  });

  it('removes a merged job, then re-sends the survivor', () => {
    const survivor = row(30);
    expect(settledEvents(job(31), { status: 'duplicate', duplicateOf: 30 })).toEqual([
      { type: 'remove', id: 31 },
      { type: 'upsert', job: survivor },
    ]);
  });

  it('removes a merged job even when the survivor is gone too', () => {
    expect(settledEvents(job(41), { status: 'duplicate', duplicateOf: 40 })).toEqual([
      { type: 'remove', id: 41 },
    ]);
  });
});
