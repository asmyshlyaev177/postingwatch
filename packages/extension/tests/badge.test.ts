import { describe, it, expect } from 'vitest';
import { badgeOf, EMPTY_STATS } from '#src/scripts/shared.js';

describe('badgeOf', () => {
  it('is blank with nothing left to classify', () => {
    expect(badgeOf(EMPTY_STATS)).toBe('');
    expect(badgeOf({ ...EMPTY_STATS, sent: 40, queued: 11, known: 29 })).toBe('');
  });

  // The regression: the badge sat on a session tally, which only ever climbs.
  it('falls as the worker drains the backlog', () => {
    const stats = { ...EMPTY_STATS, sent: 40, queued: 11, known: 29 };
    expect(badgeOf({ ...stats, pending: 11 })).toBe('11');
    expect(badgeOf({ ...stats, sent: 41, queued: 12, pending: 4 })).toBe('4');
    expect(badgeOf({ ...stats, sent: 41, queued: 12, pending: 0 })).toBe('');
  });

  it('shows the failure ahead of the backlog', () => {
    expect(badgeOf({ ...EMPTY_STATS, pending: 7, lastError: 'API answered 500' })).toBe('!');
  });
});
