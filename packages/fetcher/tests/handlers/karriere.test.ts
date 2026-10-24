import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { karriereHandler } from '#src/handlers/karriere.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 and scrubbed, so names and ids are mocks. The list is the served search page
// (18 cards, scripts removed); the postings are what fetchPageHttp hands the parsers. The plain
// posting carries the key-fact box, the branded one the employer's own template and no box.
const SEARCH = 'https://www.karriere.at/jobs/frontend?sort=date';
const POSTING = 'https://www.karriere.at/jobs/99318894';

describe('the karriere.at registry entry', () => {
  it('takes the search and the postings', () => {
    expect(getHandler(SEARCH)).toBe(karriereHandler);
    expect(getHandler(POSTING)).toBe(karriereHandler);
    expect(getHandler('https://karriere.at/jobs/full-stack?sort=date')).toBe(karriereHandler);
  });

  it('leaves other sites naming it to the generic handler', () => {
    for (const url of [
      'https://example.com/redirect?to=https://www.karriere.at/jobs/12345678',
      'https://www.karriere.at.example.com/jobs/12345678',
      'https://www.meinekarriere.at/jobs/12345678',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('karriereHandler.parseListPageLinks', () => {
  const parse = (html: string) => karriereHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 18 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('karriere-list.html'));
    expect(links).toHaveLength(18);
    expect(links[0]).toBe('https://www.karriere.at/jobs/87646363');
    expect(links.at(-1)).toBe('https://www.karriere.at/jobs/83066474');
    for (const link of links) expect(link).toMatch(/^https:\/\/www\.karriere\.at\/jobs\/\d+$/);
  });

  it('cuts a link to its id and lists a posting once', () => {
    const html = ['/jobs/12345678?utm_source=x#apply', 'https://karriere.at/jobs/12345678']
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual(['https://www.karriere.at/jobs/12345678']);
  });

  it('skips keyword and city pages, company profiles and other hosts', () => {
    const html = [
      '/jobs/wien',
      '/jobs/frontend/wien',
      '/jobs/3d-designer',
      '/jobs/inactive-job',
      '/f/mock-company',
      'https://www.example.com/jobs/12345678',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('karriereHandler.parseDetailPage', () => {
  it('reads title, company, date and description off the JSON-LD', () => {
    const parsed = karriereHandler.parseDetailPage!(fixture('karriere-detail.html'));
    expect(parsed.title).toBe('Senior Frontend Developer (w/m/d)');
    expect(parsed.company).toBe('Birch Ridge');
    expect(parsed.date).toBe('2026-10-18T00:00:00+02:00');
    const text = markdownToText(parsed.description!);
    expect(text).toContain('Arbeitsmodell');
    expect(text).toMatch(/www\.birch-ridge\.com\/$/);
  });

  it("reads a branded posting, whose body is the employer's template in an iframe", () => {
    const parsed = karriereHandler.parseDetailPage!(fixture('karriere-detail-branded.html'));
    expect(parsed.title).toBe('Senior Frontend Developer (d/w/m)');
    expect(parsed.company).toBe('Onyx Comet');
    expect(parsed.date).toBe('2026-10-22T05:30:07+02:00');
    const text = markdownToText(parsed.description!);
    expect(text).toMatch(/^Senior Frontend Developer \(d\/w\/m\)/);
    expect(text).toMatch(/www\.cobaltbison\.com\/karriere$/);
  });
});

describe('karriereHandler.parseWorkTypes', () => {
  const parse = (page: string) => karriereHandler.parseWorkTypes!(page);
  const detail = fixture('karriere-detail.html');

  it("reads the key-fact box's work model, in German and in English", () => {
    expect(parse(detail)).toEqual(['hybrid']);
    expect(parse(fixture('karriere-detail-remote.html'))).toEqual(['remote']);
    const onSite = detail.replace(
      /(Arbeitsmodell\s*<\/p>[\s\S]*?ContentText">\s*)Hybrid/,
      '$1On-site',
    );
    expect(onSite).not.toBe(detail);
    expect(parse(onSite)).toEqual(['on-site']);
  });

  it('reads a model it does not know as unknown', () => {
    const page = detail.replace(
      /(Arbeitsmodell\s*<\/p>[\s\S]*?ContentText">\s*)Hybrid/,
      '$1Flexibel',
    );
    expect(page).not.toBe(detail);
    expect(parse(page)).toEqual([]);
  });

  it('reads a branded posting as unknown, whatever its badge and text say', () => {
    const branded = fixture('karriere-detail-branded.html');
    expect(branded).toContain('Homeoffice möglich');
    expect(parse(branded)).toEqual([]);
  });
});

describe('karriereHandler.parseLocation', () => {
  it('reads the JSON-LD address', () => {
    expect(karriereHandler.parseLocation!(fixture('karriere-detail.html'))).toBe(
      'Linz, Oberösterreich, AT',
    );
  });

  it('lists every place of a posting offered in several', () => {
    const location = karriereHandler.parseLocation!(fixture('karriere-detail-remote.html'));
    const places = location!.split('; ');
    expect(places).toHaveLength(10);
    expect(places[0]).toBe('Steiermark, AT');
    expect(places).toContain('Wien, AT');
    expect(places).toContain('Voralberg, Vorarlberg, AT');
  });
});

describe('karriereHandler.shouldSkipDetail', () => {
  // A withdrawn id answers 404, an expired one 301 to a keyword search; neither carries a JobPosting.
  const notFound =
    '<main><h1>Wir haben diese Seite aus den Augen verloren.</h1><p>Zur Startseite</p></main>';

  it('skips a page without a posting', () => {
    expect(karriereHandler.shouldSkipDetail!(notFound)).toBe('closed');
    expect(karriereHandler.shouldSkipDetail!(fixture('karriere-list.html'))).toBe('closed');
  });

  it('keeps a live posting', () => {
    expect(karriereHandler.shouldSkipDetail!(fixture('karriere-detail.html'))).toBeNull();
    expect(karriereHandler.shouldSkipDetail!(fixture('karriere-detail-branded.html'))).toBeNull();
  });
});
