import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { helloworkHandler } from '#src/handlers/hellowork.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 and scrubbed, so employers and ids are mocks. The list is the served search for
// "frontend", télétravail complet or partiel, newest first (30 cards, scripts removed); the postings
// are what fetchPageHttp hands the parsers: "Télétravail complet", "Télétravail partiel", and none.
const SEARCH =
  'https://www.hellowork.com/fr-fr/emploi/recherche.html?k=frontend&t=Complet&t=Partiel&st=date';
const POSTING = 'https://www.hellowork.com/fr-fr/emplois/16591918.html';

// The posting header as the board renders it: title and employer, place and contract, then tags.
const header = ({ company = '', tags = [] as string[], after = '' } = {}) =>
  `<div id="offer-panel"><div><div class="flex flex-col"><div>` +
  `<h1><span data-cy="jobTitle">Développeur Frontend H/F</span>${company}</h1>` +
  `<ul class="mt-3 flex"><li>Paris - 75</li><li>CDI</li></ul></div>` +
  `<ul class="flex flex-wrap">${tags.map((tag) => `<li class="tag-secondary-s">${tag}</li>`).join('')}</ul>` +
  `</div></div>${after}</div>`;

describe('the hellowork.com registry entry', () => {
  it('takes the search and the postings', () => {
    expect(getHandler(SEARCH)).toBe(helloworkHandler);
    expect(getHandler(POSTING)).toBe(helloworkHandler);
    expect(getHandler('https://hellowork.com/fr-fr/emplois/16591918.html')).toBe(helloworkHandler);
  });

  it("leaves the board's other pages and other sites naming it to the generic handler", () => {
    for (const url of [
      'https://www.hellowork.com/fr-fr/entreprises/cedar-canyon-135346.html',
      'https://www.hellowork.com/fr-fr/emploi/metier_ingenieur.html',
      'https://www.hellowork.com/fr-fr/interim.html',
      'https://example.com/redirect?to=https://www.hellowork.com/fr-fr/emplois/16591918.html',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('helloworkHandler.parseListPageLinks', () => {
  const parse = (html: string) => helloworkHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 30 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('hellowork-list.html'));
    expect(links).toHaveLength(30);
    expect(links[0]).toBe('https://www.hellowork.com/fr-fr/emplois/14909883.html');
    expect(links[1]).toBe('https://www.hellowork.com/fr-fr/emplois/92413934.html');
    expect(links.at(-2)).toBe(POSTING);
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/www\.hellowork\.com\/fr-fr\/emplois\/\d+\.html$/);
    }
  });

  it('lists a posting once and drops a query string', () => {
    const html = ['/fr-fr/emplois/16591918.html?from=serp', POSTING]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([POSTING]);
  });

  it('skips employer pages, category listings and other hosts', () => {
    const html = [
      '/fr-fr/entreprises/cedar-canyon-135346.html',
      '/fr-fr/emploi/metier_ingenieur.html',
      '/fr-fr/emploi.html',
      'https://www.example.com/fr-fr/emplois/16591918.html',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('helloworkHandler.parseDetailPage', () => {
  const parse = (page: string) => helloworkHandler.parseDetailPage!(page, POSTING);

  it('reads title, employer and the publication date off the posting header', () => {
    const parsed = parse(fixture('hellowork-detail.html'));
    expect(parsed.title).toBe('Développeur Frontend H/F');
    expect(parsed.company).toBe('Cedar Canyon');
    expect(parsed.date).toBe('2026-10-12');
    expect(parse(fixture('hellowork-detail-hybrid.html'))).toMatchObject({
      title: 'Développeur Front-End React Js H/F',
      company: 'Flint Summit',
      date: '2026-10-23',
    });
  });

  it('reads the date day first', () => {
    const page = header({ after: '<p>Publiée le 05/10/2026 - Réf : 1234</p>' });
    expect(parse(page).date).toBe('2026-10-05');
  });

  it('reads an employer printed as plain text, and none for an anonymous one', () => {
    expect(parse(header({ company: '<span>Cedar Canyon</span>' })).company).toBe('Cedar Canyon');
    expect(parse(header()).company).toBeUndefined();
  });

  it('reads every section of the posting, each list item on its own line', () => {
    const text = markdownToText(parse(fixture('hellowork-detail.html')).description!);
    expect(text).toMatch(/^À noter sur ce job/);
    expect(text).toContain('Le poste est accessible en full remote.');
    expect(text).toContain("Titulaire d'un Bac +5 Informatique");
    expect(text).toContain('Cedar Canyon est un cabinet de recrutement');
    expect(text).toMatch(/^Ambiance bienveillante et saine$/m);
  });

  it('leaves the controls, the date line and the similar offers out of the description', () => {
    const page = fixture('hellowork-detail.html');
    expect(page).toContain('Ces offres pourraient aussi');
    const description = parse(page).description!;
    for (const chrome of ['Voir plus', 'Vous avez ces compétences', 'Publiée le', 'Ces offres']) {
      expect(description).not.toContain(chrome);
    }
  });
});

describe('helloworkHandler.parseWorkTypes', () => {
  const parse = (page: string) => helloworkHandler.parseWorkTypes!(page);

  it("reads the posting's télétravail tag", () => {
    expect(parse(fixture('hellowork-detail.html'))).toEqual(['remote']);
    expect(parse(fixture('hellowork-detail-hybrid.html'))).toEqual(['hybrid']);
    expect(parse(header({ tags: ['Télétravail occasionnel'] }))).toEqual(['hybrid', 'on-site']);
  });

  it('reads a posting with no tag as unknown, whatever the similar offers carry', () => {
    const page = fixture('hellowork-detail-unstated.html');
    expect(page).toContain('Télétravail partiel');
    expect(parse(page)).toEqual([]);
  });

  it('reads only the tag, never the description', () => {
    const page = header({
      tags: ['Bac +5'],
      after: '<div><section><ul><li>Télétravail complet</li></ul></section></div>',
    });
    expect(parse(page)).toEqual([]);
  });
});

describe('helloworkHandler.parseLocation', () => {
  it("reads the header's place", () => {
    expect(helloworkHandler.parseLocation!(fixture('hellowork-detail.html'))).toBe('Lyon 3e - 69');
    expect(helloworkHandler.parseLocation!(fixture('hellowork-detail-unstated.html'))).toBe(
      'Nice - 06',
    );
  });
});

describe('helloworkHandler.shouldSkipDetail', () => {
  // The 410 page an expired posting answers with, as fetchPageHttp hands it over (2026-10-24).
  const expired =
    '<main><section><div><span>Cette offre d&#39;emploi <span>chez Cedar Canyon</span> ' +
    "n'est plus disponible</span><h1><span>Développeur Frontend H/F</span></h1></div></section></main>";

  it('skips an expired posting', () => {
    expect(helloworkHandler.shouldSkipDetail!(expired)).toBe('closed');
  });

  it('keeps a live posting, whatever its description says', () => {
    const live = fixture('hellowork-detail.html');
    expect(helloworkHandler.shouldSkipDetail!(live)).toBeNull();
    const mentions = live.replace(
      'Le poste est accessible en full remote.',
      "Cette offre d'emploi n'est plus disponible",
    );
    expect(helloworkHandler.shouldSkipDetail!(mentions)).toBeNull();
  });
});
