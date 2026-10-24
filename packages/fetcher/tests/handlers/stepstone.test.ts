import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { stepstoneHandler } from '#src/handlers/stepstone.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 through a VPN exit (the board walls Georgia), as the browser rendered them;
// scrubbed, so names and ids are mocks. The list is a 7-day Frontend Developer search.
const SEARCH = 'https://www.stepstone.de/jobs/frontend-developer?ag=age_7&orderByField=date';
const POSTING =
  'https://www.stepstone.de/stellenangebote--Frontend-Developer-m-w-d-Berlin-acme--12345678-inline.html';

describe('the StepStone registry entry', () => {
  it("takes the search and the postings on the group's country hosts", () => {
    for (const url of [
      SEARCH,
      POSTING,
      'https://www.stepstone.at/jobs/frontend-developer',
      'https://www.stepstone.be/jobs/frontend-developer',
      'https://stepstone.de/jobs/frontend-developer',
    ]) {
      expect(getHandler(url), url).toBe(stepstoneHandler);
    }
  });

  it('leaves other sites that carry a StepStone link to the generic handler', () => {
    for (const url of [
      'https://example.com/redirect?to=https://www.stepstone.de/jobs/frontend-developer',
      'https://notstepstone.de/jobs/frontend-developer',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('stepstoneHandler.parseListPageLinks', () => {
  const parse = (html: string, pageUrl = SEARCH) =>
    stepstoneHandler.parseListPageLinks!(html, pageUrl);

  it("reads the page's 25 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('stepstone-list.html'));
    expect(links).toHaveLength(25);
    expect(links[0]).toBe(
      'https://www.stepstone.de/stellenangebote--Frontend-Developer-Typescript-Engineer-m-w-d-Hamburg-coral-lantern--77170514-inline.html',
    );
    expect(links.at(-1)).toBe(
      'https://www.stepstone.de/stellenangebote--Frontend-Entwickler-w-m-d-Muenster-Paderborn-sage-marsh--11249612-inline.html',
    );
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/www\.stepstone\.de\/stellenangebote--.+--\d+-inline\.html$/);
    }
  });

  it('cuts the ranking tracker off a card link and lists a posting once', () => {
    const html = [`${POSTING}?rltr=1_1_25_seorl_m_1_0_0_0_0_0`, POSTING]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([POSTING]);
  });

  it('keeps the host the list was read from', () => {
    const html =
      '<a href="/stellenangebote--Frontend-Developer-Wien-acme--12345678-inline.html">x</a>';
    expect(parse(html, 'https://www.stepstone.at/jobs/frontend-developer')).toEqual([
      'https://www.stepstone.at/stellenangebote--Frontend-Developer-Wien-acme--12345678-inline.html',
    ]);
  });

  it('skips the pager, related searches, company pages and other sites', () => {
    const html = [
      '/jobs/frontend-developer?siteId=250&action=paging_next&page=2&ag=age_7',
      '/jobs/react-developer',
      '/cmp/de/acme-12345/jobs',
      'https://example.com/stellenangebote--Frontend-Developer-acme--12345678-inline.html',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('stepstoneHandler.parseDetailPage', () => {
  const parse = (page: string) => stepstoneHandler.parseDetailPage!(page);

  it("reads title, employer, date and the whole description off the posting's JSON-LD", () => {
    const parsed = parse(fixture('stepstone-detail.html'));
    expect(parsed.title).toBe(
      'Software Engineer Fullstack (.NET / Vue.js) mit Perspektive Software Architect (m/w/d) - Hybrid oder remote',
    );
    expect(parsed.company).toBe('Basalt Bison AG');
    expect(parsed.date).toBe('2026-10-20T05:24:34.037Z');
    const text = markdownToText(parsed.description ?? '');
    expect(text).toMatch(/^Unsere Standorte/);
    expect(text).toContain('Hybrid oder Fulltime Homeoffice');
    expect(text).toContain('freuen uns dich kennenzulernen');
  });

  it('falls back to the rendered sections when a page carries no JSON-LD', () => {
    const html = fixture('stepstone-detail.html').replace(
      /<script type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/g,
      '',
    );
    const parsed = parse(html);
    expect(parsed.title).toMatch(/^Software Engineer Fullstack/);
    expect(parsed.company).toBe('Basalt Bison AG');
    expect(markdownToText(parsed.description ?? '')).toContain('Hybrid oder Fulltime Homeoffice');
  });
});

describe('stepstoneHandler.parseLocation', () => {
  const parse = (name: string) => stepstoneHandler.parseLocation!(fixture(name));

  it('is the header line, which keeps every place the employer named', () => {
    expect(parse('stepstone-detail.html')).toBe(
      'Hannover, München, Berlin, Leipzig, Passau, Home Office',
    );
    expect(parse('stepstone-detail-remote.html')).toBe('Remote');
    expect(parse('stepstone-detail-onsite.html')).toBe('München');
  });
});

describe('stepstoneHandler.parseWorkTypes', () => {
  const parse = (html: string) => stepstoneHandler.parseWorkTypes!(html);
  const header = (location: string, workType = 'Homeoffice möglich, Vollzeit') =>
    `<ul><li data-at="metadata-location">${location}</li><li data-at="metadata-work-type">${workType}</li></ul>`;

  it('reads remote where the employer typed it as the place', () => {
    expect(parse(fixture('stepstone-detail-remote.html'))).toEqual(['remote']);
    expect(parse(header('Germany (remote)'))).toEqual(['remote']);
  });

  it('reads remote off a "Home Office" entry in a list of offices', () => {
    expect(parse(fixture('stepstone-detail.html'))).toEqual(['remote']);
  });

  it('is unknown for an office, "Homeoffice möglich" or not', () => {
    // The fixture's own text says remote work is not possible, under the same flag.
    expect(parse(fixture('stepstone-detail-onsite.html'))).toEqual([]);
    expect(parse(header('Berlin', 'Vollzeit'))).toEqual([]);
    expect(parse(header('Homeoffice-Allee 3, Berlin'))).toEqual([]);
  });
});
