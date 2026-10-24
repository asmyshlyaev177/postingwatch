import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { jobbankHandler } from '#src/handlers/jobbank.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 over plain HTTPS and scrubbed, so names, job numbers and ids are mocks.
// detail: a posting the employer filed on Job Bank (Hybrid); -remote: the same, Remote;
// -partner: a Talent.com posting Job Bank relays, its work location the "On site" every partner shows.
const SEARCH =
  'https://www.jobbank.gc.ca/jobsearch/jobsearch?searchstring=front+end+developer&sort=D&fn21=21234';
const POSTING = 'https://www.jobbank.gc.ca/jobsearch/jobposting/12345678';

const links = (...hrefs: string[]) => hrefs.map((href) => `<a href="${href}">x</a>`).join('');

describe('the jobbank.gc.ca registry entry', () => {
  it('takes the search and the postings', () => {
    expect(getHandler(SEARCH)).toBe(jobbankHandler);
    expect(getHandler(POSTING)).toBe(jobbankHandler);
    expect(getHandler(`${POSTING};jsessionid=ABC123.jobsearch75?source=searchresults`)).toBe(
      jobbankHandler,
    );
  });

  it("leaves the board's other pages and other sites naming it to the generic handler", () => {
    for (const url of [
      'https://www.jobbank.gc.ca/marketreport/jobs/12345/67890',
      'https://www.jobbank.gc.ca/jobsearch/jobpostingexpired',
      'https://example.com/redirect?to=www.jobbank.gc.ca/jobsearch/jobposting/12345678',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('jobbankHandler.parseListPageLinks', () => {
  const parse = (html: string) => jobbankHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 25 result cards in listing order", () => {
    const found = parse(fixture('jobbank-list.html'));
    expect(found).toHaveLength(25);
    expect(found[0]).toBe('https://www.jobbank.gc.ca/jobsearch/jobposting/50456098');
    expect(found.at(-1)).toBe('https://www.jobbank.gc.ca/jobsearch/jobposting/27924261');
    for (const link of found) {
      expect(link).toMatch(/^https:\/\/www\.jobbank\.gc\.ca\/jobsearch\/jobposting\/\d+$/);
    }
  });

  it('cuts the session and the tracking off a link, and keeps a posting once', () => {
    const html = links(
      '/jobsearch/jobposting/12345678;jsessionid=ABC123.jobsearch75?source=searchresults',
      '/jobsearch/jobposting/12345678',
      'https://www.jobbank.gc.ca/jobsearch/jobposting/12345678?source=searchresults',
    );
    expect(parse(html)).toEqual([POSTING]);
  });

  it('skips the pager, the alerts, the expired page and the French twin site', () => {
    const html = links(
      '/jobsearch/jobsearch?term=front+end+developer&page=2&sort=D',
      '/jobsearch/jobalert/indregister/fn21=21234',
      '/jobsearch/jobpostingexpired',
      '/marketreport/jobs/12345/67890',
      'https://www.guichetemplois.gc.ca/rechercheemplois/offredemploi/12345678',
    );
    expect(parse(html)).toEqual([]);
  });
});

describe('jobbankHandler.parseDetailPage', () => {
  const parse = (name: string) => jobbankHandler.parseDetailPage!(fixture(name));

  it("reads an employer's own posting off the page's RDFa", () => {
    const parsed = parse('jobbank-detail.html');
    expect(parsed.title).toBe('front-end developer');
    expect(parsed.company).toBe('Birch Meadow');
    expect(parsed.date).toBe('October 22, 2026');
  });

  it("takes the employer's own posting as its description, and not the page around it", () => {
    const text = markdownToText(parse('jobbank-detail.html').description!);
    expect(text).toMatch(/^Overview\b/);
    expect(text).toContain('Work must be completed both in person and remotely.');
    expect(text).toContain('Do not apply if you are not authorized to work in Canada');
    for (const chrome of ['Similar job postings', 'Report a problem', 'Median wage']) {
      expect(text).not.toContain(chrome);
    }
  });

  it("reads a partner posting's own title and its relayed description", () => {
    const parsed = parse('jobbank-detail-partner.html');
    expect(parsed.title).toBe('Backend Engineer - Remote');
    expect(parsed.company).toBe('Indigo Beacon');
    expect(parsed.date).toBe('October 23, 2026');
    const text = markdownToText(parsed.description!);
    expect(text).toMatch(/^Senior Software Engineer\b/);
    expect(text).toContain('Model Context Protocol (MCP)');
    expect(text).not.toContain('<h2>');
  });

  it('reports no description for a partner posting Job Bank relays without one', () => {
    const html = fixture('jobbank-detail-partner.html').replace(
      /(<span class="hidden" property="description">)[\s\S]*?(<\/span>)/,
      '$1$2',
    );
    expect(jobbankHandler.parseDetailPage!(html).description).toBeUndefined();
  });
});

describe('jobbankHandler.parseWorkTypes', () => {
  const parse = (name: string) => jobbankHandler.parseWorkTypes!(fixture(name));
  const withWorkLocation = (value: string) =>
    fixture('jobbank-detail.html').replace(
      /(<span class="wb-inv">Work location<\/span>\s*<span>)Hybrid(<\/span>)/,
      `$1${value}$2`,
    );

  it('reads the work location an employer filed on Job Bank', () => {
    expect(parse('jobbank-detail.html')).toEqual(['hybrid']);
    expect(parse('jobbank-detail-remote.html')).toEqual(['remote']);
    expect(jobbankHandler.parseWorkTypes!(withWorkLocation('On site'))).toEqual(['on-site']);
  });

  it('reads a road or relocating job as unknown', () => {
    expect(jobbankHandler.parseWorkTypes!(withWorkLocation('On the road job'))).toEqual([]);
  });

  // Every partner posting reads "On site", remote ones included (42 of 42, 2026-10-24).
  it("ignores a partner posting's work location", () => {
    const html = fixture('jobbank-detail-partner.html');
    expect(html).toMatch(/Work location<\/span>\s*<span>On site</);
    expect(parse('jobbank-detail-partner.html')).toEqual([]);
  });
});

describe('jobbankHandler.parseLocation', () => {
  const parse = (name: string) => jobbankHandler.parseLocation!(fixture(name));

  it('reads the city and province of a workplace', () => {
    expect(parse('jobbank-detail.html')).toBe('Kirkland, QC');
    expect(parse('jobbank-detail-partner.html')).toBe('Ottawa, ON');
  });

  it('reads a remote posting as remote, with the city it is based in', () => {
    expect(parse('jobbank-detail-remote.html')).toBe('Remote based in Toronto, ON');
  });
});

describe('jobbankHandler.shouldSkipDetail', () => {
  it('keeps a posting and skips the page an expired one redirects to', () => {
    expect(jobbankHandler.shouldSkipDetail!(fixture('jobbank-detail.html'))).toBeNull();
    expect(jobbankHandler.shouldSkipDetail!(fixture('jobbank-detail-partner.html'))).toBeNull();
    const expired =
      '<main><h1 property="name" id="wb-cont">Job posting expired</h1>' +
      '<p>This job posting is no longer available, please try another search.</p></main>';
    expect(jobbankHandler.shouldSkipDetail!(expired)).toBe('closed');
  });
});
