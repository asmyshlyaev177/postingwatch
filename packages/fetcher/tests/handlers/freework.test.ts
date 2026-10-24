import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { freeworkHandler } from '#src/handlers/freework.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 and scrubbed, so employers are mocks. The list is the served search for
// "frontend" by date (16 cards); the postings are what fetchPageHttp hands the parsers: a
// "Télétravail partiel" freelance mission, a "Télétravail 100%" one and a CDI with no remote row.
const SEARCH = 'https://www.free-work.com/fr/tech-it/jobs?query=frontend&sort=date';
const POSTING =
  'https://www.free-work.com/fr/tech-it/job-mission/developpeur-front-end-javascript-node-react-angular-vue/posting-84027705';

const factsGrid = (rows: string[]) =>
  `<aside><div class="grid">${rows
    .map(
      (row) =>
        `<div class="flex items-center py-1"><span class="w-6"></span><span class="w-full text-sm line-clamp-2">${row}</span></div>`,
    )
    .join('')}</div></aside>`;

describe('the free-work registry entry', () => {
  it('takes the search and the postings', () => {
    expect(getHandler(SEARCH)).toBe(freeworkHandler);
    expect(
      getHandler('https://www.free-work.com/fr/tech-it/jobs?query=fullstack&remote=full'),
    ).toBe(freeworkHandler);
    expect(getHandler(POSTING)).toBe(freeworkHandler);
  });

  it("leaves the board's other pages and other sites naming it to the generic handler", () => {
    for (const url of [
      'https://www.free-work.com/fr/companies/acme',
      'https://www.free-work.com/fr/tech-it/forum/t/evolution-de-poste',
      'https://www.free-work.com/fr/tech-it/jobs/blog/metiers-it/some-article',
      'https://example.com/redirect?to=https://www.free-work.com/fr/tech-it/jobs',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('freeworkHandler.parseListPageLinks', () => {
  const parse = (html: string) => freeworkHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 16 posting links in listing order, and none of its other links", () => {
    const links = parse(fixture('freework-list.html'));
    expect(links).toHaveLength(16);
    expect(links[0]).toBe(
      'https://www.free-work.com/fr/tech-it/job-mission/developpeur-autre-langage-cobol-perl-vba-ruby-shell/posting-94738954',
    );
    expect(links.at(-1)).toBe(
      'https://www.free-work.com/fr/tech-it/job-mission/developpeur-front-end-javascript-node-react-angular-vue/posting-62245349',
    );
    for (const link of links) {
      expect(link).toMatch(
        /^https:\/\/www\.free-work\.com\/fr\/tech-it\/job-mission\/[^/?#]+\/[^/?#]+$/,
      );
    }
  });

  it('keys a posting by its path, once', () => {
    const html = [
      '/fr/tech-it/job-mission/lead-developer/posting-72418881',
      '/fr/tech-it/job-mission/lead-developer/posting-72418881?utm_source=alert#apply',
      'https://www.free-work.com/fr/tech-it/job-mission/lead-developer/posting-72418881',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([
      'https://www.free-work.com/fr/tech-it/job-mission/lead-developer/posting-72418881',
    ]);
  });

  it('skips city listings, the forum, the blog, companies and other hosts', () => {
    const html = [
      '/fr/tech-it/jobs/paris',
      '/fr/tech-it/jobs/blog/talents-it/le-cv-tech',
      '/fr/tech-it/forum/t/trouver-sa-1er-mission',
      '/fr/companies/acme',
      '/fr/tech-it/job-mission/lead-developer',
      'https://example.com/fr/tech-it/job-mission/lead-developer/posting-72418881',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('freeworkHandler.parseDetailPage', () => {
  const parse = (name: string) => freeworkHandler.parseDetailPage!(fixture(name));

  it('reads title, company and date off the JSON-LD', () => {
    const parsed = parse('freework-detail.html');
    expect(parsed.title).toBe('Développeur Fullstack .net/ React.js (F/H)');
    expect(parsed.company).toBe('Aspen Dune');
    expect(parsed.date).toBe('2026-10-24T00:45:56+02:00');
  });

  // The JSON-LD description carries the first section only; the profile and the team follow it.
  it('reads every section of the posting, under its heading', () => {
    const text = markdownToText(parse('freework-detail.html').description!);
    expect(text).toMatch(/^Dans le cadre du développement d’une solution dédiée/);
    expect(text).toContain('Profil recherché');
    expect(text).toContain('Expertise en C# et maîtrise de .NET Core / ASP.NET.');
    expect(text).toContain('Environnement de travail');
    expect(text).toMatch(/orientée vers la résolution des enjeux rencontrés sur le terrain\.$/);
  });

  it("leaves the employer's profile and the sign-up pitch out of the description", () => {
    const html = fixture('freework-detail.html');
    const description = parse('freework-detail.html').description!;
    expect(html).toContain('Sourcing / chasseur de têtes');
    expect(description).not.toContain('Sourcing / chasseur de têtes');
    expect(description).not.toContain('Postulez à cette offre');
  });

  it('falls back to the JSON-LD description on a page without the rendered sections', () => {
    const html = fixture('freework-detail.html').replace(/html-renderer/g, 'renamed');
    const text = markdownToText(freeworkHandler.parseDetailPage!(html).description!);
    expect(text).toMatch(/^Dans le cadre du développement d’une solution dédiée/);
    expect(text).not.toContain('Profil recherché');
  });
});

describe('freeworkHandler.parseWorkTypes', () => {
  const parse = (html: string) => freeworkHandler.parseWorkTypes!(html);

  it('reads the "Télétravail" row of the posting', () => {
    expect(parse(fixture('freework-detail-remote.html'))).toEqual(['remote']);
    expect(parse(fixture('freework-detail.html'))).toEqual(['hybrid']);
  });

  // The board hides the row when the employer picks "none" (remoteMode.none).
  it('reads a facts grid with no remote row as on-site', () => {
    expect(parse(fixture('freework-detail-onsite.html'))).toEqual(['on-site']);
    expect(
      parse(factsGrid(['Dès que possible', '2 à 5 ans d’expérience', 'Paris, France'])),
    ).toEqual(['on-site']);
  });

  it('reads an unknown remote label, and a page without the facts grid, as unknown', () => {
    expect(
      parse(factsGrid(['Dès que possible', 'Télétravail occasionnel', 'Paris, France'])),
    ).toEqual([]);
    expect(parse('<main><p>Télétravail 100%</p></main>')).toEqual([]);
  });
});

describe('freeworkHandler.parseLocation', () => {
  it('reads the JSON-LD address', () => {
    expect(freeworkHandler.parseLocation!(fixture('freework-detail.html'))).toBe(
      'Ramonville-Saint-Agne, Occitanie, FR',
    );
  });
});

describe('freeworkHandler.shouldSkipDetail', () => {
  it('skips a page without a JobPosting, which a dead id lands on, and keeps a posting', () => {
    expect(freeworkHandler.shouldSkipDetail!('<html><body><h1>404</h1></body></html>')).toBe(
      'closed',
    );
    expect(freeworkHandler.shouldSkipDetail!(fixture('freework-detail.html'))).toBeNull();
  });
});
