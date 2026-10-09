import { describe, it, expect } from 'vitest';
import {
  COMMENT_MARKER,
  getSiteLines,
  isSkippedSiteLine,
  isWebAddress,
  siteFrontPage,
} from '#src/job-site-lines.js';

describe('isWebAddress', () => {
  it.each([
    'https://ats.local/boards',
    'http://localhost:3456/generic/jobs',
    'https://www.indeed.com/jobs?q=%22W-8BEN%22&l=Remote&fromage=7&sort=date',
    'https://my.greenhouse.io/jobs?query=react&work_type[]=remote',
    'https://f.example/café',
  ])('takes %s', (url) => {
    expect(isWebAddress(url)).toBe(true);
  });

  // The first three are what the old sites.jsonc habits turn into on a line.
  it.each([
    ['a note after the address', 'https://a.example/jobs // flaky'],
    ['two addresses', 'https://a.example/jobs https://b.example/jobs'],
    ['two joined by a comma', 'https://a.example/jobs, https://b.example/jobs'],
    ['a tab inside', 'https://a.example/jobs\tb'],
    ['no scheme', 'example.com/jobs'],
    ['a scheme the browser should not open', 'javascript:alert(1)'],
    ['another scheme', 'ftp://a.example/'],
    ['a local file', 'file:///etc/passwd'],
    ['no host', 'https://'],
    ['a misspelt scheme', 'htps://a.example/'],
  ])('refuses %s', (_why, text) => {
    expect(isWebAddress(text)).toBe(false);
  });
});

describe('getSiteLines', () => {
  it('numbers the lines that name a site as an editor does, past comments and blank lines', () => {
    const jobSites = [
      `${COMMENT_MARKER} Boards that need no login.`,
      '  https://a.example/jobs  ',
      '',
      `   ${COMMENT_MARKER} https://off.example/jobs`,
      'not a site',
    ].join('\n');

    expect(getSiteLines(jobSites)).toEqual([
      { number: 2, text: 'https://a.example/jobs' },
      { number: 5, text: 'not a site' },
    ]);
  });

  it('reads a note after an address as part of the line, for the check to refuse', () => {
    expect(isSkippedSiteLine('https://a.example/jobs // flaky')).toBe(false);
    expect(isSkippedSiteLine('\t')).toBe(true);
  });
});

describe('siteFrontPage', () => {
  const jobSites = [
    '// needs a login',
    'https://www.indeed.com/jobs?q=react',
    'https://www.indeed.com/jobs?q=vue',
    'https://boards.greenhouse.io/acme/jobs?x=1 // a note',
    'not a site',
  ].join('\n');

  it("is the origin of the board's first listed address, with a trailing slash", () => {
    expect(siteFrontPage('www.indeed.com', jobSites)).toBe('https://www.indeed.com/');
  });

  it('names no page for a site the lines leave out', () => {
    expect(siteFrontPage('evil.example', jobSites)).toBeUndefined();
  });

  // The address with a note is no web address, so a line the check refuses opens nothing.
  it('passes a line that is not a web address', () => {
    expect(siteFrontPage('boards.greenhouse.io', jobSites)).toBeUndefined();
  });
});
