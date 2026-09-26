import { describe, it, expect } from 'vitest';
import { formatPosted } from '#src/lib/dates.js';

describe('formatPosted', () => {
  it('keeps the date and time a board wrote, less the milliseconds and zone', () => {
    expect(formatPosted('2026-09-23T18:30:00.000Z')).toBe('2026-09-23 18:30:00');
    expect(formatPosted('2026-09-11T19:30:54.766Z')).toBe('2026-09-11 19:30:54');
    expect(formatPosted('2021-08-14T16:42:11Z')).toBe('2021-08-14 16:42:11');
    expect(formatPosted('2026-09-25T11:27:07+02:00')).toBe('2026-09-25 11:27:07');
    expect(formatPosted('2026-09-24T16:02:12+0000')).toBe('2026-09-24 16:02:12');
    expect(formatPosted('2026-02-11T14:14:53')).toBe('2026-02-11 14:14:53');
    expect(formatPosted('2026-09-21T00:00:00.000Z')).toBe('2026-09-21 00:00:00');
  });

  it('leaves a date alone and a board text as they came', () => {
    for (const posted of ['2022-03-22', '1 hour ago', 'Reposted 1 hour ago', '23 Sep 2026']) {
      expect(formatPosted(posted)).toBe(posted);
    }
  });
});
