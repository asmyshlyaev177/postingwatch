import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { cvlibraryHandler } from '#src/handlers/cvlibrary.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 through a UK VPN exit and scrubbed, so names and ids are mocks. The list is
// the rendered search (20 cards, scripts removed); the postings are what fetchPageHttp hands over.
const SEARCH = 'https://www.cv-library.co.uk/frontend-developer-jobs?posted=3&order=-posted';
const POSTING = 'https://www.cv-library.co.uk/job/464847574/full-stack-engineer';

describe('the cv-library.co.uk registry entry', () => {
  it('takes the search and the postings', () => {
    expect(getHandler(SEARCH)).toBe(cvlibraryHandler);
    expect(getHandler(POSTING)).toBe(cvlibraryHandler);
    expect(getHandler('https://cv-library.co.uk/job/12345678')).toBe(cvlibraryHandler);
  });

  it('leaves other sites naming it to the generic handler', () => {
    for (const url of [
      'https://example.com/redirect?to=https://www.cv-library.co.uk/job/12345678',
      'https://www.mycv-library.co.uk/job/12345678',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('cvlibraryHandler.parseListPageLinks', () => {
  const parse = (html: string) => cvlibraryHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 20 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('cvlibrary-list.html'));
    expect(links).toHaveLength(20);
    expect(links[0]).toBe(POSTING);
    expect(links.at(-1)).toBe(
      'https://www.cv-library.co.uk/job/690306369/senior-full-stack-developer',
    );
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/www\.cv-library\.co\.uk\/job\/\d+\/[^/?]+$/);
    }
  });

  it('drops the query and lists a posting once', () => {
    const html = [
      '/job/12345678/front-end-developer?jobId=12345678&search_id=search.abc',
      'https://www.cv-library.co.uk/job/12345678/front-end-developer',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual(['https://www.cv-library.co.uk/job/12345678/front-end-developer']);
  });

  it('skips company pages, keyword searches, login links and other hosts', () => {
    const html = [
      '/list-jobs/247710/cedar-kestrel',
      '/frontend-developer-jobs-in-london?posted=3',
      '/work-from-home-jobs',
      '/login?jobId=12345678',
      '/job/front-end-developer',
      'https://www.example.com/job/12345678/front-end-developer',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('cvlibraryHandler.parseDetailPage', () => {
  const html = fixture('cvlibrary-detail.html');

  it('reads title, date and the whole description off the JSON-LD', () => {
    const parsed = cvlibraryHandler.parseDetailPage!(html);
    expect(parsed.title).toBe('Full Stack Engineer');
    expect(parsed.date).toBe('2026-10-23T16:13:17Z');
    const text = markdownToText(parsed.description!);
    expect(text).toMatch(/^I'm currently working on an exciting Full Stack Engineering contract/);
    expect(text).toMatch(/England and Wales$/);
    expect(text).not.toContain('Similar Jobs');
  });

  it('reads the company off the header byline, never the JSON-LD placeholder', () => {
    expect(html).toContain('"hiringOrganization":{"@type":"Organization","name":"confidential"}');
    expect(cvlibraryHandler.parseDetailPage!(html).company).toBe('Amber Quarry');
    const office = fixture('cvlibrary-detail-office.html');
    expect(cvlibraryHandler.parseDetailPage!(office).company).toBe('Coral Vista');
  });

  it('reads no company from a posting whose header names none', () => {
    const page = html.replace(/<a [^>]*data-qa="company-name-link"[^>]*>.*?<\/a>/, '');
    expect(cvlibraryHandler.parseDetailPage!(page).company).toBeUndefined();
  });
});

describe('cvlibraryHandler.parseLocation', () => {
  it("reads the header's place, which a remote-ticked posting's JSON-LD leaves out", () => {
    expect(fixture('cvlibrary-detail.html')).not.toContain('"addressLocality"');
    expect(cvlibraryHandler.parseLocation!(fixture('cvlibrary-detail.html'))).toBe(
      'Manchester, Greater Manchester',
    );
    expect(cvlibraryHandler.parseLocation!(fixture('cvlibrary-detail-office.html'))).toBe(
      'Liverpool, Merseyside',
    );
  });

  it('falls back to the JSON-LD without the header row', () => {
    const page = fixture('cvlibrary-detail-office.html').replace('data-qa="job-view-location"', '');
    expect(cvlibraryHandler.parseLocation!(page)).toBe('Liverpool, England');
  });
});

describe('cvlibraryHandler.parseWorkTypes', () => {
  it('reads no work type, even where the JSON-LD says TELECOMMUTE', () => {
    // The remote tick sat on a posting asking for "2 days onsite" (checked 2026-10-24).
    const ticked = fixture('cvlibrary-detail.html');
    expect(ticked).toContain('"jobLocationType":"TELECOMMUTE"');
    expect(cvlibraryHandler.parseWorkTypes?.(ticked) ?? []).toEqual([]);
  });
});

describe('cvlibraryHandler.shouldSkipDetail', () => {
  // The 410 page's module for an expired posting, as fetchPageHttp hands it over (2026-10-24).
  const expired =
    '<h1 class="JobSearchPageTitle_title__x" data-qa="search-header-txt">Site Engineer</h1>' +
    '<h2 class="ExpiredJobModule_title__x" data-qa="expired-job-title">Site Engineer</h2>';

  it('skips an expired posting', () => {
    expect(cvlibraryHandler.shouldSkipDetail!(expired)).toBe('closed');
  });

  it('keeps a live posting, whatever its description says', () => {
    const live = fixture('cvlibrary-detail.html');
    expect(cvlibraryHandler.shouldSkipDetail!(live)).toBeNull();
    const mentions = live.replace('Full Stack Engineering contract', 'expired job');
    expect(cvlibraryHandler.shouldSkipDetail!(mentions)).toBeNull();
  });
});
