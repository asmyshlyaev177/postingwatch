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

  it('drops a zone written after a space, and a fraction before it', () => {
    expect(formatPosted('2026-09-18 17:01:08 UTC')).toBe('2026-09-18 17:01:08');
    expect(formatPosted('2026-09-30 00:25:00.177642+00')).toBe('2026-09-30 00:25:00');
    expect(formatPosted('September 30, 2026 at 3:47:03 PM GMT+0')).toBe(
      'September 30, 2026 at 3:47:03 PM',
    );
  });

  // Java's Date.toString(), as careers.capgemini.com writes it (job 13157).
  it("rewrites Java's weekday-month-day-time-zone-year as a date and time", () => {
    expect(formatPosted('Thu Oct 01 02:01:00 UTC 2026')).toBe('2026-10-01 02:01:00');
    expect(formatPosted('Mon Sep 21 02:00:00 CEST 2026')).toBe('2026-09-21 02:00:00');
    expect(formatPosted('Fri Dec 25 09:15:30 GMT+05:30 2026')).toBe('2026-12-25 09:15:30');
  });

  it('reads the same date and time whatever zone follows it', () => {
    const bases = [
      '2026-09-23T18:30:00',
      '2026-09-23 18:30:00',
      '2026-09-23T18:30:00.000',
      '2026-09-23 18:30:00.177642',
      'September 30, 2026 at 3:47:03 PM',
    ];
    const zones = ['Z', ' UTC', ' GMT', '+00', '+0000', '+00:00', '-05:00', ' GMT+0', ' GMT+5:30'];
    for (const base of bases) {
      const shown = formatPosted(base);
      expect(shown).not.toMatch(/UTC|GMT|Z$|[+-]\d{2}(?::?\d{2})?$/);
      for (const zone of zones) expect(formatPosted(`${base}${zone}`)).toBe(shown);
    }
  });

  it('leaves a date alone and a board text as they came', () => {
    const asWritten = [
      '2022-03-22',
      '2026-9-24',
      '30/09/26',
      '2026-09-17 00:00:00',
      '1 hour ago',
      'Reposted 1 hour ago',
      'Reposted now',
      'Posted today',
      '23 Sep 2026',
    ];
    for (const posted of asWritten) expect(formatPosted(posted)).toBe(posted);
  });
});
