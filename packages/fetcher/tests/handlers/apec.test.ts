import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { apecHandler } from '#src/handlers/apec.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 in a browser and scrubbed, so employers, recruiters and offer numbers are mocks.
// Each page is what the browser's extractors hand the parsers: <title>, JSON-LD and the body,
// scripts removed. The list is "frontend", Télétravail total, 30 days, newest first (10 cards);
// the postings state "Total possible", "Partiel possible", "Ponctuel autorisé" and no row at all.
const SEARCH =
  'https://www.apec.fr/candidat/recherche-emploi.html/emploi?motsCles=frontend&sortsType=DATE&typesTeletravail=20767';
const POSTING = 'https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/411490501I';

// The informations block of a posting, as the Angular app renders it.
const infoBlock = (teletravail: string | null) =>
  '<apec-poste-informations><div class="row border-T"><div class="col-lg-4">' +
  '<div class="details-post"><h4>Salaire</h4><span>45 - 50 k€ brut annuel</span></div>' +
  (teletravail === null
    ? ''
    : `<div class="details-post"><h4>Télétravail</h4><span>${teletravail}</span></div>`) +
  '</div><div class="col-lg-8 border-L"><div class="details-post"><h4>Descriptif du poste</h4>' +
  '<p>Le télétravail total est possible pour les profils confirmés de notre équipe.</p>' +
  '</div></div></div></apec-poste-informations>';

describe('the APEC registry entry', () => {
  it('takes the search and the postings, on either host spelling', () => {
    for (const url of [
      SEARCH,
      POSTING,
      'https://www.apec.fr/candidat/recherche-emploi.html/emploi?motsCles=fullstack',
      `${POSTING}?motsCles=frontend&selectedIndex=0&page=0`,
      'https://apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/411490501I',
    ]) {
      expect(getHandler(url), url).toBe(apecHandler);
    }
  });

  it("leaves the board's other pages and sites naming it to the generic handler", () => {
    for (const url of [
      'https://www.apec.fr/candidat/mon-espace.html',
      'https://www.apec.fr/recruteur.html',
      'https://www.apec.fr/candidat/recherche-emploi/postuler-a-une-offre.html',
      'https://example.com/redirect?to=https://www.apec.fr/candidat/recherche-emploi.html/emploi',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('apecHandler.parseListPageLinks', () => {
  const parse = (html: string) => apecHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 10 result cards in listing order", () => {
    const links = parse(fixture('apec-list.html'));
    expect(links).toHaveLength(10);
    expect(links[0]).toBe(POSTING);
    expect(links.at(-1)).toBe(
      'https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/102137768Q',
    );
    for (const link of links) {
      expect(link).toMatch(
        /^https:\/\/www\.apec\.fr\/candidat\/recherche-emploi\.html\/emploi\/detail-offre\/\d+[A-Z]$/,
      );
    }
  });

  it("drops the card's search query and lists a posting once", () => {
    const html =
      '<a href="/candidat/recherche-emploi.html/emploi/detail-offre/123456789W?motsCles=frontend&amp;selectedIndex=0&amp;page=0">a</a>' +
      '<a href="https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/123456789W">b</a>';
    expect(parse(html)).toEqual([
      'https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/123456789W',
    ]);
  });

  it('skips the apply form, the searches and other sites', () => {
    const html = [
      '/candidat/recherche-emploi/postuler-a-une-offre.html#candidature/promotion/123456789W?to=int',
      '/candidat/recherche-emploi.html/emploi?motsCles=frontend&page=1',
      'https://example.com/candidat/recherche-emploi.html/emploi/detail-offre/123456789W',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('apecHandler on a fully remote posting', () => {
  const html = fixture('apec-detail.html');

  it('reads the title, the employer and the JSON-LD date', () => {
    const page = apecHandler.parseDetailPage!(html, POSTING);
    expect(page.title).toBe('Forward Deployed Engineer – AI / Data F/H');
    expect(page.company).toBe('Quartz Grove');
    expect(new Date(page.date ?? '').toISOString()).toBe('2026-10-21T09:44:07.000Z');
  });

  it("reads every section of the ad, and none of the skills widget or the recruiter's name", () => {
    const text = markdownToText(apecHandler.parseDetailPage!(html, POSTING).description ?? '');
    expect(text).toContain('Descriptif du poste');
    expect(text).toContain('Profil recherché');
    expect(text).toContain('Minimum 3 ans d’expérience');
    expect(text).toContain('Entreprise');
    expect(text).not.toContain('Personne en charge du recrutement');
    expect(text).not.toContain('Autres offres');
    expect(text).not.toContain('Savoir-être');
  });

  it('reads remote off the Télétravail row and the place off the header', () => {
    expect(apecHandler.parseWorkTypes!(html)).toEqual(['remote']);
    expect(apecHandler.parseLocation!(html)).toBe('Paris 01 - 75');
  });
});

describe('apecHandler on the other Télétravail values', () => {
  it('reads "Partiel possible" as hybrid', () => {
    const html = fixture('apec-detail-hybrid.html');
    expect(apecHandler.parseWorkTypes!(html)).toEqual(['hybrid']);
    expect(apecHandler.parseLocation!(html)).toBe('Paris 07 - 75');
  });

  it('reads "Ponctuel autorisé" as an office job with some home days', () => {
    const html = fixture('apec-detail-occasional.html');
    expect(apecHandler.parseWorkTypes!(html)).toEqual(['hybrid', 'on-site']);
    expect(apecHandler.parseDetailPage!(html, POSTING).company).toBe('Cedar Falcon');
    expect(apecHandler.parseLocation!(html)).toBe('Nanterre - 92');
  });

  it('reads no work type from a posting without the row, whatever its text says', () => {
    expect(apecHandler.parseWorkTypes!(fixture('apec-detail-unstated.html'))).toEqual([]);
    expect(apecHandler.parseWorkTypes!(infoBlock(null))).toEqual([]);
  });

  it('reads no work type from a value the board did not offer on 2026-10-24', () => {
    expect(apecHandler.parseWorkTypes!(infoBlock('Selon profil'))).toEqual([]);
    expect(apecHandler.parseWorkTypes!(infoBlock('Total possible'))).toEqual(['remote']);
  });
});

describe('apecHandler.shouldSkipDetail', () => {
  // As /detail-offre/<id> rendered a withdrawn offer on 2026-10-24, with status 200.
  it('skips an offer that is no longer online as closed', () => {
    const expired =
      '<div class="container card block-erreur mx-lg-auto"><div class="block-erreur-container">' +
      "<p>L'offre</p><h1>Responsable développement territorial</h1><h2>Ploufragan - 22</h2>" +
      "<p>n'est plus en ligne</p></div></div>";
    expect(apecHandler.shouldSkipDetail!(expired)).toBe('closed');
  });

  it('keeps a live posting, whatever its ad says', () => {
    expect(apecHandler.shouldSkipDetail!(fixture('apec-detail.html'))).toBeNull();
    const prose = infoBlock('Total possible').replace(
      'Le télétravail',
      "Notre ancienne offre n'est plus en ligne. Le télétravail",
    );
    expect(apecHandler.shouldSkipDetail!(prose)).toBeNull();
  });
});
