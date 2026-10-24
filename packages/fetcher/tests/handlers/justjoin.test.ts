import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { justjoinHandler } from '#src/handlers/justjoin.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 from /job-offers/all-locations/javascript?keyword=frontend&workplace=remote&sortBy=published,
// whose canonical is SEARCH; scrubbed, so names and slugs are mocks. Both pages are what
// fetchPageHttp hands the parsers: no scripts but the JSON-LD.
const SEARCH = 'https://justjoin.it/job-offers/remote/javascript?keyword=frontend&sortBy=published';

const badgePage = (label: string, jsonLd = '') =>
  `${jsonLd}<div><div><svg class="lucide lucide-briefcase"></svg></div><div>Full-time</div></div>` +
  `<div><div><svg class="lucide lucide-map-pinned"></svg></div><div>${label}</div></div>`;
const TELECOMMUTE_LD =
  '<script type="application/ld+json">{"@type":"JobPosting","jobLocationType":"TELECOMMUTE"}</script>';

describe('the justjoin.it registry entry', () => {
  it('takes the searches and the postings', () => {
    expect(getHandler(SEARCH)).toBe(justjoinHandler);
    expect(getHandler('https://justjoin.it/job-offers/remote?keyword=fullstack')).toBe(
      justjoinHandler,
    );
    expect(getHandler('https://justjoin.it/job-offer/posting-44593493')).toBe(justjoinHandler);
  });

  it("leaves the board's other pages and other sites naming it to the generic handler", () => {
    for (const url of [
      'https://justjoin.it/brands/story/company',
      'https://example.com/redirect?to=justjoin.it/job-offer/posting-44593493',
      'https://notjustjoin.it/job-offer/posting-44593493',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('justjoinHandler.parseListPageLinks', () => {
  const parse = (html: string) => justjoinHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 50 result cards in listing order", () => {
    const links = parse(fixture('justjoin-list.html'));
    expect(links).toHaveLength(50);
    expect(links[0]).toBe('https://justjoin.it/job-offer/posting-44593493');
    expect(links.at(-1)).toBe('https://justjoin.it/job-offer/posting-97242266');
    for (const link of links)
      expect(link).toMatch(/^https:\/\/justjoin\.it\/job-offer\/[a-z0-9-]+$/);
  });

  it('keys a promoted card by its slug alone, once', () => {
    const html = [
      'https://justjoin.it/job-offer/posting-44593493?promo=third',
      '/job-offer/posting-44593493',
      'https://justjoin.it/job-offer/posting-44593493/',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual(['https://justjoin.it/job-offer/posting-44593493']);
  });

  it('skips the pager, the categories, brand pages and other hosts', () => {
    const html = [
      '/job-offers/all-locations/javascript?page=2',
      '/job-offers/remote/javascript',
      'https://justjoin.it/brands/story/company',
      'https://rocketjobs.pl/oferta-pracy/frontend-developer-warszawa',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('justjoinHandler.parseDetailPage', () => {
  const html = fixture('justjoin-detail.html');
  const parse = (page: string) => justjoinHandler.parseDetailPage!(page);

  it('reads title, company and date off the JSON-LD', () => {
    const parsed = parse(html);
    expect(parsed.title).toBe('Full-Stack Engineer');
    expect(parsed.company).toBe('Sage Atlas');
    expect(parsed.date).toBe('2026-10-23T23:05:52.746259Z');
  });

  // The JSON-LD description is the same text with its paragraphs glued together.
  it('reads the whole description with its paragraphs, and not the tech stack or the apply form', () => {
    const description = parse(html).description!;
    const text = markdownToText(description);
    expect(text).toMatch(/^Join Sage Atlas, where we build world-class gaming experiences/);
    expect(text).toMatch(/will be discussed during the recruitment process\.$/);
    expect(description).toMatch(/\n+What You'll Do\n/);
    expect(description).not.toContain('Tech stack');
    expect(description).not.toContain('By applying, I consent');
  });

  it('falls back to the JSON-LD description when the page has no description block', () => {
    const withoutBlock = html.replace(/>Job description</, '>Opis<');
    const text = markdownToText(parse(withoutBlock).description!);
    expect(text).toMatch(/^Join Sage Atlas, where we build world-class gaming experiences/);
  });
});

describe('justjoinHandler.parseWorkTypes', () => {
  const parse = (page: string) => justjoinHandler.parseWorkTypes!(page);

  it('reads the workplace badge', () => {
    expect(parse(fixture('justjoin-detail.html'))).toEqual(['on-site']);
    expect(parse(badgePage('Remote'))).toEqual(['remote']);
    expect(parse(badgePage('Hybrid'))).toEqual(['hybrid']);
    expect(parse(badgePage('Office'))).toEqual(['on-site']);
  });

  it('takes the badge over the JSON-LD, which marks remote postings only', () => {
    expect(parse(badgePage('Hybrid', TELECOMMUTE_LD))).toEqual(['hybrid']);
  });

  it('falls back to JSON-LD TELECOMMUTE without a known badge, and is unknown with neither', () => {
    expect(parse(TELECOMMUTE_LD)).toEqual(['remote']);
    expect(parse(badgePage('Mobile'))).toEqual([]);
    expect(parse('<h1>Frontend Developer</h1>')).toEqual([]);
  });
});

describe('justjoinHandler.parseLocation', () => {
  it("reads the JSON-LD address, the posting's office city", () => {
    expect(justjoinHandler.parseLocation!(fixture('justjoin-detail.html'))).toBe('Krakow, PL');
  });
});

describe('justjoinHandler.shouldSkipDetail', () => {
  it('skips a page without a JobPosting, which a dead id lands on, and keeps a posting', () => {
    expect(justjoinHandler.shouldSkipDetail!('<html><body><h1>404</h1></body></html>')).toBe(
      'closed',
    );
    expect(justjoinHandler.shouldSkipDetail!(fixture('justjoin-detail.html'))).toBeNull();
  });
});
