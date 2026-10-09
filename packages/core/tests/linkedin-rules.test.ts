import { describe, expect, it } from 'vitest';
import {
  isPostedDate,
  isRelativeDate,
  skipReasonOf,
  workTypeOfBadge,
} from '#src/linkedin-rules.js';
import { CLOSED_SKIP_REASON } from '#src/types.js';

describe('workTypeOfBadge', () => {
  it.each([
    ['Remote', 'remote'],
    ['RemoteFull-time', 'remote'],
    ['Hybrid · Full-time', 'hybrid'],
    ['On-site', 'on-site'],
    ['onsite', 'on-site'],
    ['On site Full-time', 'on-site'],
  ])('%s → %s', (text, expected) => {
    expect(workTypeOfBadge(text)).toBe(expected);
  });

  it('reads prose that only mentions an arrangement as no badge', () => {
    expect(workTypeOfBadge('Remote-first culture')).toBeNull();
    expect(workTypeOfBadge('We are hybrid')).toBeNull();
  });
});

describe('skipReasonOf', () => {
  it('closes a posting that stopped taking applications', () => {
    expect(skipReasonOf('This job is No longer accepting applications')).toBe(CLOSED_SKIP_REASON);
  });

  it('ignores the applicant count of a repost', () => {
    expect(skipReasonOf('Reposted 2 days ago · 183 applicants')).toBeUndefined();
  });

  it.each([
    ['Over 100 people clicked apply', '>100 clicked apply'],
    ['Over 200 applicants', '>200 applicants'],
    ['1,205 applicants', '1205 applicants'],
    ['100+ applicants', '100 applicants'],
  ])('%s → %s', (text, expected) => {
    expect(skipReasonOf(text)).toBe(expected);
  });

  it('keeps a posting under 100 applicants', () => {
    expect(skipReasonOf('42 applicants')).toBeUndefined();
  });
});

describe('dates', () => {
  it('reads a bare relative date', () => {
    expect(isRelativeDate('3 weeks ago')).toBe(true);
    expect(isRelativeDate('just now')).toBe(true);
    expect(isRelativeDate(' 56 minutes ago ')).toBe(true);
    expect(isRelativeDate('Posted 3 weeks ago')).toBe(false);
    expect(isRelativeDate('Tbilisi, Georgia')).toBe(false);
  });

  it('reads the header line as a date with or without its prefix', () => {
    expect(isPostedDate('Reposted 10 hours ago')).toBe(true);
    expect(isPostedDate('4 hours ago')).toBe(true);
    expect(isPostedDate('183 applicants')).toBe(false);
  });
});
