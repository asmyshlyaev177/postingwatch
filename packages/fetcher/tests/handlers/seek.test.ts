import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { seekHandler } from '#src/handlers/seek.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 from nz.seek.com in a browser and scrubbed, so names and ids are mocks. Each
// page is what the browser's extractors hand the parsers: <title> plus the body, scripts removed.
const SEARCH = 'https://nz.seek.com/frontend-developer-jobs?daterange=3&sortmode=ListedDate';
const POSTING = 'https://nz.seek.com/job/23350049';

// The header block of a posting, as SEEK renders it.
const header = (location: string) =>
  `<div data-automation="jobDetailsPage"><h1 data-automation="job-detail-title">UI Engineer</h1>` +
  `<span data-automation="advertiser-name">Cedar Bison</span>` +
  `<span data-automation="job-detail-location">${location}</span>` +
  `<span data-automation="job-detail-work-type">Full time</span><span>Posted 30+d ago</span></div>`;

describe('the SEEK registry entry', () => {
  it('takes both countries on every host they answer on', () => {
    for (const url of [
      SEARCH,
      POSTING,
      'https://www.seek.co.nz/frontend-developer-jobs/remote?daterange=3',
      'https://seek.co.nz/job/12345678',
      'https://au.seek.com/job/12345678',
      'https://www.seek.com.au/frontend-developer-jobs/remote',
      'https://seek.com.au/job/12345678',
    ]) {
      expect(getHandler(url), url).toBe(seekHandler);
    }
  });

  it('leaves its other apps and sites naming it to the generic handler', () => {
    for (const url of [
      'https://nz.employer.seek.com/products/jobads',
      'https://help.nz.seek.com/s/',
      'https://example.com/redirect?to=https://nz.seek.com/job/12345678',
      'https://www.seekbusiness.com.au/',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('seekHandler.parseListPageLinks', () => {
  const parse = (html: string, pageUrl = SEARCH) => seekHandler.parseListPageLinks!(html, pageUrl);

  it("reads the page's 28 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('seek-list.html'));
    expect(links).toHaveLength(28);
    expect(links[0]).toBe('https://nz.seek.com/job/51502429');
    expect(links.at(-1)).toBe('https://nz.seek.com/job/12742345');
    for (const link of links) expect(link).toMatch(/^https:\/\/nz\.seek\.com\/job\/\d+$/);
  });

  it('drops the tracking query and fragment, and lists a posting once', () => {
    const html =
      '<a href="/job/12345678?type=standard&ref=search-standalone#sol=abc">a</a>' +
      '<a href="/job/12345678?type=standard&ref=search-standalone&origin=cardTitle#sol=abc">b</a>';
    expect(parse(html)).toEqual(['https://nz.seek.com/job/12345678']);
  });

  it('keys a posting to its country host whichever host links it', () => {
    const html = '<a href="https://www.seek.co.nz/job/12345678">a</a>';
    expect(parse(html)).toEqual(['https://nz.seek.com/job/12345678']);
    const au = '<a href="/job/87654321">a</a>';
    expect(parse(au, 'https://www.seek.com.au/frontend-developer-jobs')).toEqual([
      'https://au.seek.com/job/87654321',
    ]);
  });

  it('skips the apply form, the searches and the company pages', () => {
    const html = [
      '/job/12345678/apply',
      '/frontend-developer-jobs/remote?daterange=3',
      '/cedar-bison-jobs/at-this-company',
      '/oauth/login?returnUrl=%2Fjob%2F12345678',
      'https://nz.employer.seek.com/job/12345678',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('seekHandler on a remote posting', () => {
  const html = fixture('seek-detail.html');

  it('reads the title, the advertiser, the posted line and the whole ad', () => {
    const page = seekHandler.parseDetailPage!(html, POSTING);
    expect(page.title).toBe('Contract Senior Software Engineer (React, Python)');
    expect(page.company).toBe('Cinder Walrus');
    expect(page.date).toBe('2d ago');
    const text = markdownToText(page.description ?? '');
    expect(text).toContain('Tech Stack : React (STRONG), Typescript, Python (STRONG), AWS.');
    expect(text).toContain('A valid NZ work visa is a pre-requisite');
    expect(text).not.toContain('Report this job ad');
  });

  it('reads remote off the location line and keeps the place without it', () => {
    expect(seekHandler.parseWorkTypes!(html)).toEqual(['remote']);
    expect(seekHandler.parseLocation!(html)).toBe('Auckland');
  });
});

describe('seekHandler on a hybrid posting', () => {
  const html = fixture('seek-detail-hybrid.html');

  it('reads hybrid and the place', () => {
    expect(seekHandler.parseDetailPage!(html, POSTING).company).toBe('Aspen Bridge');
    expect(seekHandler.parseWorkTypes!(html)).toEqual(['hybrid']);
    expect(seekHandler.parseLocation!(html)).toBe('Auckland');
  });
});

describe('seekHandler on an on-site posting', () => {
  const html = fixture('seek-detail-onsite.html');

  // The page prints no arrangement for on-site; only the stripped app state names it.
  it('reads no work type and the whole place', () => {
    expect(seekHandler.parseWorkTypes!(html)).toEqual([]);
    expect(seekHandler.parseLocation!(html)).toBe('Auckland Airport, Auckland');
    expect(seekHandler.parseDetailPage!(html, POSTING).date).toBe('1d ago');
  });
});

describe('seekHandler location line', () => {
  it('reads an on-site label if the page prints one', () => {
    expect(seekHandler.parseWorkTypes!(header('Wellington (On-site)'))).toEqual(['on-site']);
    expect(seekHandler.parseLocation!(header('Wellington (On-site)'))).toBe('Wellington');
  });

  it('keeps a bracket that names no arrangement as part of the place', () => {
    expect(seekHandler.parseWorkTypes!(header('Sydney NSW (CBD)'))).toEqual([]);
    expect(seekHandler.parseLocation!(header('Sydney NSW (CBD)'))).toBe('Sydney NSW (CBD)');
  });

  it('reads nothing from a page with no location line', () => {
    expect(seekHandler.parseWorkTypes!('<h1>Loading</h1>')).toEqual([]);
    expect(seekHandler.parseLocation!('<h1>Loading</h1>')).toBeNull();
  });

  // chrono reads "1d ago" but not "30+d ago", which then counts as no date rather than a wrong one.
  it('hands the posted line over as SEEK prints it', () => {
    expect(seekHandler.parseDetailPage!(header('Wellington'), POSTING).date).toBe('30+d ago');
  });
});

describe('seekHandler.shouldSkipDetail', () => {
  // As nz.seek.com/job/<id> rendered a withdrawn posting on 2026-10-24, with status 200.
  it('skips a posting that is no longer advertised as closed', () => {
    const expired =
      '<div role="main"><div data-automation="expiredJobPage"><h2>This job is no longer advertised</h2>' +
      '<span>Jobs remain on SEEK for 30 days, unless the advertiser removes them sooner.</span></div></div>';
    expect(seekHandler.shouldSkipDetail!(expired)).toBe('closed');
  });

  it('keeps a live posting, whatever its ad says', () => {
    expect(seekHandler.shouldSkipDetail!(fixture('seek-detail.html'))).toBeNull();
    const prose = `${header('Auckland')}<div data-automation="jobAdDetails">This job is no longer advertised elsewhere.</div>`;
    expect(seekHandler.shouldSkipDetail!(prose)).toBeNull();
  });
});
