import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { trademeHandler } from '#src/handlers/trademe.js';
import { factsFromPage } from '#src/scraper.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 through a New Zealand exit and scrubbed, so names and ids are mocks. The list
// is the rendered search body as the list reader hands it over (7 cards); the posting is what
// fetchPageHttp hands the parsers.
const SEARCH =
  'https://www.trademe.co.nz/a/jobs/it/search?search_string=frontend&sort_order=JobsLatestListingDesc';
const POSTING =
  'https://www.trademe.co.nz/a/jobs/it/programming-development/auckland/auckland-city/full-time/listing/6646873867';

describe('the trademe.co.nz registry entry', () => {
  it('takes the job search and the postings', () => {
    expect(getHandler(SEARCH)).toBe(trademeHandler);
    expect(getHandler(POSTING)).toBe(trademeHandler);
    expect(getHandler('https://trademe.co.nz/a/jobs/work-from-home/it')).toBe(trademeHandler);
  });

  it("leaves Trade Me's other markets and other sites naming it to the generic handler", () => {
    for (const url of [
      'https://www.trademe.co.nz/a/property/residential/rent/auckland/listing/1234567890',
      'https://www.trademe.co.nz/a/motors/cars/toyota/listing/1234567890',
      'https://example.com/redirect?to=https://www.trademe.co.nz/a/jobs/it/search',
      'https://www.nottrademe.co.nz/a/jobs/it/search',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('trademeHandler.parseListPageLinks', () => {
  const parse = (html: string) => trademeHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 7 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('trademe-list.html'));
    expect(links).toHaveLength(7);
    expect(links[0]).toBe(
      'https://www.trademe.co.nz/a/jobs/it/programming-development/auckland/auckland-city/full-time/listing/7170695262',
    );
    expect(links[4]).toBe(POSTING);
    expect(links.at(-1)).toBe(
      'https://www.trademe.co.nz/a/jobs/it/business-systems-analysts/auckland/manukau-city/full-time/listing/3579887070',
    );
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/www\.trademe\.co\.nz\/a\/jobs\/[^?]+\/listing\/\d+$/);
    }
  });

  it('drops the search tracking and lists a posting once', () => {
    const html = [
      '/a/jobs/it/testing/wellington/wellington/contract-temp/listing/1234567890?rsqid=abc-001',
      'https://www.trademe.co.nz/a/jobs/it/testing/wellington/wellington/contract-temp/listing/1234567890',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([
      'https://www.trademe.co.nz/a/jobs/it/testing/wellington/wellington/contract-temp/listing/1234567890',
    ]);
  });

  it("skips categories, other markets' listings and other hosts", () => {
    const html = [
      '/a/jobs/it/programming-development',
      '/a/jobs/work-from-home/it',
      '/a/jobs/salary-guide',
      '/a/marketplace/electronics/listing/1234567890',
      '/a/property/residential/sale/auckland/listing/1234567890',
      'https://www.example.com/a/jobs/it/testing/wellington/wellington/full-time/listing/1234567890',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('trademeHandler.parseDetailPage', () => {
  const html = fixture('trademe-detail.html');

  it('reads title, company, date and the whole description off the JSON-LD', () => {
    const parsed = trademeHandler.parseDetailPage!(html);
    expect(parsed.title).toBe('Principal Engineer - Remote');
    expect(parsed.company).toBe('Birch Raven');
    expect(parsed.date).toBe('2026-10-14');
    const text = markdownToText(parsed.description!);
    expect(text).toMatch(/^About us\nBirch Raven is the all-in-one POS/);
    expect(text).toMatch(/work close to the venues that use our software every day$/);
  });
});

describe('trademeHandler.parseLocation', () => {
  it('reads the JSON-LD address', () => {
    expect(trademeHandler.parseLocation!(fixture('trademe-detail.html'))).toBe(
      'Auckland City, Auckland, NZ',
    );
  });
});

describe('a Trade Me posting read through the scraper', () => {
  const site = { key: 'trademe', name: 'trademe', url: SEARCH, enabled: true };
  const html = fixture('trademe-detail.html');
  const text = 'Principal Engineer, remote from anywhere in Australia or New Zealand. '.repeat(20);

  it('states no work type, though its title and description say remote', () => {
    const meta = { title: '', date: '', resolvedUrl: POSTING, html };
    const facts = factsFromPage(site, POSTING, text, meta, trademeHandler);
    expect(facts.handler).toBe('trademe');
    expect(facts.workTypes).toBeUndefined();
    expect(facts.location).toBe('Auckland City, Auckland, NZ');
  });
});
