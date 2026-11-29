import { describe, it, expect } from 'vitest';
import { driftedHandlers, isDrifted, missLimit } from '#src/health/handler-health.js';
import type { FieldHealth } from '#src/health/handler-health.js';

/** A field with `found` of `pages` before a streak of `missed` pages over `missedRuns` runs. */
const field = (over: Partial<FieldHealth>): FieldHealth => ({
  pages: 100,
  found: 100,
  missed: 0,
  missedRuns: 0,
  ...over,
});

describe('a required field', () => {
  it('drifts at 8 pages in a row without it, from 2 runs', () => {
    expect(isDrifted(field({ required: true, missed: 8, missedRuns: 2 }))).toBe(true);
    expect(isDrifted(field({ required: true, missed: 7, missedRuns: 2 }))).toBe(false);
  });

  it('never on one run, which can be one employer or a batch of closed postings', () => {
    expect(isDrifted(field({ required: true, missed: 40, missedRuns: 1 }))).toBe(false);
  });

  it('needs no history: a board broken from its first page is broken', () => {
    expect(isDrifted(field({ required: true, pages: 0, found: 0, missed: 8, missedRuns: 2 }))).toBe(
      true,
    );
  });
});

describe('an optional field', () => {
  // The streak a hit rate makes a 1-in-10,000 chance, never under the required floor.
  // 55: wellfound's policy field, 9 misses in a row on 2026-11-24 from one batch of postings.
  it.each([
    [100, 8],
    [94, 8],
    [55, 12],
    [50, 14],
    [6, 149],
  ])('found on %i of 100 pages before, drifts at %i misses', (found, limit) => {
    expect(missLimit(field({ found }))).toBe(limit);
  });

  it('is never judged on fewer than 20 pages, or on a field the handler never found', () => {
    expect(missLimit(field({ pages: 19, found: 19 }))).toBe(Infinity);
    expect(missLimit(field({ pages: 500, found: 0 }))).toBe(Infinity);
    expect(isDrifted(field({ pages: 19, found: 19, missed: 300, missedRuns: 9 }))).toBe(false);
  });
});

describe('driftedHandlers', () => {
  it('names only the drifted fields, each with the hit rate it fell from', () => {
    const report = driftedHandlers({
      lever: {
        company: field({ required: true }),
        location: field({
          found: 75,
          missed: 9,
          missedRuns: 2,
          missedSince: '2026-10-03T08:00:00.000Z',
          lastFoundAt: '2026-10-03T06:00:00.000Z',
        }),
      },
      ashby: { posted: field({ required: true, missed: 3, missedRuns: 2 }) },
      greenhouse: {
        company: field({ required: true, pages: 0, found: 0, missed: 8, missedRuns: 2 }),
        description: field({ required: true, missed: 12, missedRuns: 3 }),
      },
    });

    expect(report).toEqual([
      {
        handler: 'greenhouse',
        fields: [
          expect.objectContaining({ field: 'company', required: true, hitRate: null }),
          expect.objectContaining({ field: 'description', missed: 12, missedRuns: 3, hitRate: 1 }),
        ],
      },
      {
        handler: 'lever',
        fields: [
          {
            field: 'location',
            required: false,
            missed: 9,
            missedRuns: 2,
            since: '2026-10-03T08:00:00.000Z',
            lastFoundAt: '2026-10-03T06:00:00.000Z',
            hitRate: 0.75,
          },
        ],
      },
    ]);
  });
});
