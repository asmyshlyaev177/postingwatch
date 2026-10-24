import { describe, expect, it } from 'vitest';
import {
  isPostedDate,
  isRelativeDate,
  skipReasonOf,
  stripHiringTeam,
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

// Shapes from LinkedIn page texts in the store (2026-10-24), names replaced.
const BEFORE = 'Show match details\nBETA • Is this information helpful?\n';
const AFTER = 'About the job\nThe Team + The Role\nBuild the editor.\nApply';

const withSection = (section: string) => `${BEFORE}${section}\n${AFTER}`;

describe('stripHiringTeam', () => {
  it.each([
    [
      'the hiring team alone',
      'People you can reach out to\nMeet the hiring team\nAlice Doe\n• 3rd\nDirector of Engineering, Site Lead\nMessage',
    ],
    [
      'a job poster with "Show all"',
      'People you can reach out to\nMeet the hiring team\nAlice Doe\n• 3rd\nSenior Technical Recruiter at Acme\nJob poster\nMessage\nShow all',
    ],
    [
      'a network contact before the hiring team',
      'People you can reach out to\nBob Roe\n• 1st\nHR specialist\nPeople in your network\nMessage\nMeet the hiring team\nAlice Doe\n• 2nd\nPrincipal IT Recruiter at Acme\nJob poster\nMessage',
    ],
    [
      'a network contact and no hiring team',
      'People you can reach out to\nBob Roe\n• 1st\nHRD at Acme\nPeople in your network\nMessage',
    ],
  ])('cuts the section with %s, keeping both sides byte for byte', (_, section) => {
    const result = stripHiringTeam(withSection(section));
    expect(result).toBe(`Show match details\nBETA • Is this information helpful?\n${AFTER}`);
    expect(result).not.toMatch(/Alice Doe|Bob Roe/);
  });

  it('cuts a section that ends the text', () => {
    expect(
      stripHiringTeam(
        `${AFTER}\nPeople you can reach out to\nMeet the hiring team\nAlice Doe\n• 3rd\nMessage`,
      ),
    ).toBe(AFTER);
  });

  it('returns a text without the section unchanged', () => {
    expect(stripHiringTeam(AFTER)).toBe(AFTER);
  });

  it('keeps the phrase when it is prose about the interview process', () => {
    const prose =
      '-   First interview (60 min): Meet the hiring team, learn more about Acme, and discuss your experience.\n03 Technical Interview (45–60 mins) Meet the hiring team to discuss your skills.\nAbout the job';
    expect(stripHiringTeam(prose)).toBe(prose);
  });
});
