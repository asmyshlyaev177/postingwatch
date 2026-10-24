import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { finnHandler } from '#src/handlers/finn.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 and scrubbed, so names and ids are mocks. The list is the rendered search as the
// browser's extractor hands it over (body, no scripts); each posting is what the plain fetch hands the
// parsers (JSON-LD kept, nav and header gone), its "similar ads" section cut for the real ids it held.
const SEARCH = 'https://www.finn.no/job/search?q=frontend&sort=PUBLISHED_DESC';
const POSTING = 'https://www.finn.no/job/ad/314698619';

describe('the finn registry entry', () => {
  it('takes the job search and its postings on both hosts', () => {
    for (const url of [
      SEARCH,
      POSTING,
      'https://www.finn.no/job/fulltime/search.html?q=frontend&sort=PUBLISHED_DESC',
      'https://finn.no/job/ad/314698619',
    ]) {
      expect(getHandler(url), url).toBe(finnHandler);
    }
  });

  it("leaves finn's other markets and sites naming it to the generic handler", () => {
    for (const url of [
      'https://www.finn.no/realestate/homes/search.html?q=oslo',
      'https://www.finn.no/mobility/search/car',
      'https://example.com/redirect?to=https://www.finn.no/job/ad/314698619',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('finnHandler.parseListPageLinks', () => {
  const parse = (html: string) => finnHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 50 result cards in listing order", () => {
    const links = parse(fixture('finn-list.html'));
    expect(links).toHaveLength(50);
    expect(links[0]).toBe('https://www.finn.no/job/ad/989822211');
    expect(links.at(-1)).toBe('https://www.finn.no/job/ad/536875855');
    for (const link of links) expect(link).toMatch(/^https:\/\/www\.finn\.no\/job\/ad\/\d+$/);
  });

  it('resolves relative links onto the www host, drops the query and lists a posting once', () => {
    const html =
      '<a href="/job/ad/12345678?utm_source=x">a</a>' +
      '<a href="https://finn.no/job/ad/12345678#apply">b</a>';
    expect(parse(html)).toEqual(['https://www.finn.no/job/ad/12345678']);
  });

  it("skips the filters, the other markets' ads and other sites", () => {
    const html = [
      'https://www.finn.no/job/search?home_office=1',
      'https://www.finn.no/realestate/homes/ad.html?finnkode=12345678',
      'https://www.finn.no/job/ad/12345678/apply',
      'https://www.finn.no/report/ad?adId=12345678',
      'https://example.com/job/ad/12345678',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('finnHandler on a posting offering hybrid and office work', () => {
  const html = fixture('finn-detail.html');

  it('reads the title, employer, date and the whole ad out of the JSON-LD', () => {
    const page = finnHandler.parseDetailPage!(html, POSTING);
    expect(page.title).toBe('Full-Stack Utvikler');
    expect(page.company).toBe('Lichen Lantern AS');
    expect(page.date).toBe('2026-09-23');
    const text = markdownToText(page.description ?? '');
    expect(text).toContain('Kjennskap til MCP (Model Context Protocol), Azure OpenAI Service');
    expect(text).toContain('Oppstart: Fra og med august 2026');
    // FINN's own AI summary ("Kortversjonen") and the contact card are not the employer's ad.
    expect(text).not.toContain('Kortversjonen');
    expect(text).not.toContain('Spørsmål om stillingen');
  });

  it('reads every arrangement the Hjemmekontor field lists, and the place', () => {
    expect(finnHandler.parseWorkTypes!(html)).toEqual(['hybrid', 'on-site']);
    expect(finnHandler.parseLocation!(html)).toBe('Oslo, NO');
  });
});

describe('finnHandler on a home-office posting', () => {
  const html = fixture('finn-detail-remote.html');

  it('reads remote off "Kun hjemmekontor"', () => {
    expect(finnHandler.parseDetailPage!(html).company).toBe('Copper Harbor');
    expect(finnHandler.parseWorkTypes!(html)).toEqual(['remote']);
  });
});

describe('finnHandler on a posting with no Hjemmekontor field', () => {
  const html = fixture('finn-detail-unstated.html');

  it('reads no work type and still reads the rest', () => {
    expect(finnHandler.parseWorkTypes!(html)).toEqual([]);
    expect(finnHandler.parseDetailPage!(html).date).toBe('2026-10-23');
    expect(finnHandler.parseLocation!(html)).toBe('Stavanger, NO');
  });

  it("does not read the header's plain-text copy of the field or a search link elsewhere", () => {
    const page =
      '<div>Mulighet for hjemmekontor Kun hjemmekontor</div>' +
      '<p>Se også <a href="https://www.finn.no/job/search?q=remote">remote</a></p>';
    expect(finnHandler.parseWorkTypes!(page)).toEqual([]);
  });
});

describe('finnHandler.shouldSkipDetail', () => {
  it('skips a page without a JobPosting, which a dead id lands on, and keeps a posting', () => {
    expect(finnHandler.shouldSkipDetail!('<html><body><h1>404</h1></body></html>')).toBe('closed');
    expect(finnHandler.shouldSkipDetail!(fixture('finn-detail.html'))).toBeNull();
  });
});

describe('finnHandler.parseLocation', () => {
  it('reports the hiring country for a remote posting and the place for the rest', () => {
    // The JSON-LD address of a remote posting is the employer's seat, not where it hires.
    expect(finnHandler.parseLocation!(fixture('finn-detail-remote.html'))).toBe('NO');
    expect(finnHandler.parseLocation!(fixture('finn-detail.html'))).toBe('Oslo, NO');
  });
});
