import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { infojobsHandler } from '#src/handlers/infojobs.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 from infojobs.net in a browser and scrubbed, so names are mocks. Each page is
// what the browser's extractors hand the parsers: <title> plus the body, scripts removed. The list
// was scrolled to the bottom first, which is what draws its lazy cards.
const SEARCH =
  'https://www.infojobs.net/jobsearch/search-results/list.xhtml?keyword=frontend&teleworkingIds=2&sinceDate=_7_DAYS&sortBy=PUBLICATION_DATE';
const POSTING =
  'https://www.infojobs.net/alcobendas/desarrollador-senior-react/of-i48e0118d3c570ec3dc399970b260ec';

// The posting header's facts row, as InfoJobs renders it.
const header = (items: string[], published = 'Hace 5d') =>
  '<div class="ij-Box ij-OfferDetailHeader"><h1 class="ij-Heading">UI Engineer</h1>' +
  '<div class="ij-Box ij-OfferDetailHeader-detailsList">' +
  items
    .map((item) => `<div class="ij-Box ij-OfferDetailHeader-detailsList-item"><p>${item}</p></div>`)
    .join('') +
  '</div><ul class="ij-Box ij-OfferDetailHeader-publishedAt"><li>Publicada ' +
  `<span class="ij-FormatterSincedate" data-testid="sincedate-tag">${published}</span></li></ul></div>`;

describe('the infojobs registry entry', () => {
  it('takes the search, on either path, and the postings', () => {
    for (const url of [SEARCH, POSTING, 'https://www.infojobs.net/ofertas-trabajo/frontend']) {
      expect(getHandler(url), url).toBe(infojobsHandler);
    }
  });

  it("leaves the board's employer pages and other sites naming it to the generic handler", () => {
    for (const url of [
      'https://www.infojobs.net/acme-corp/em-i905448795202369331939378670689',
      'https://acme.ofertas-trabajo.infojobs.net',
      'https://salarios.infojobs.net/',
      'https://example.com/out?to=https://www.infojobs.net/madrid/x/of-i48e0118d3c570ec3dc399970b260ec',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('infojobsHandler.parseListPageLinks', () => {
  const parse = (html: string) => infojobsHandler.parseListPageLinks!(html, SEARCH);

  it("reads the search's 20 result cards in listing order", () => {
    const links = parse(fixture('infojobs-list.html'));
    expect(links).toHaveLength(20);
    expect(links[0]).toBe(
      'https://www.infojobs.net/madrid/web-application-developer/of-i441e93510d7c2c9a4ae2696dd468ca',
    );
    expect(links.at(-1)).toBe(
      'https://www.infojobs.net/madrid/desarrollador-software-ai-software-engineer-m-f-d/of-ia3fb6b752f83fe92bbc3a1d3717110',
    );
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/www\.infojobs\.net\/[^/]+\/[^/]+\/of-i[0-9a-f]+$/);
    }
  });

  // Cards link protocol-relative, with the search's own paging and sort in the query.
  it('drops the query and the fragment, and keeps a posting once', () => {
    const html = [
      '//www.infojobs.net/madrid/a-b/of-i0123456789abcdef?applicationOrigin=search-new&page=1&sortBy=RELEVANCE',
      'https://www.infojobs.net/madrid/a-b/of-i0123456789abcdef#top',
    ]
      .map((href) => `<ul class="ij-OfferList"><li><a href="${href}">x</a></li></ul>`)
      .join('');
    expect(parse(html)).toEqual(['https://www.infojobs.net/madrid/a-b/of-i0123456789abcdef']);
  });

  // Below the results the page offers related searches' postings, which the filters did not pick.
  it('reads only the result list, not postings linked elsewhere on the page', () => {
    const html =
      '<ul class="ij-OfferList"><li><a href="//www.infojobs.net/madrid/a/of-i0123456789abcdef">x</a></li></ul>' +
      '<section><a href="//www.infojobs.net/madrid/b/of-ifedcba9876543210">related</a></section>';
    expect(parse(html)).toEqual(['https://www.infojobs.net/madrid/a/of-i0123456789abcdef']);
  });

  it('skips employer pages, facets and other hosts inside the list', () => {
    const html = [
      'https://www.infojobs.net/acme/em-i5647495245331125',
      '//acme.ofertas-trabajo.infojobs.net',
      '/ofertas-trabajo/madrid',
      'https://example.com/madrid/a/of-i0123456789abcdef',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(`<ul class="ij-OfferList"><li>${html}</li></ul>`)).toEqual([]);
  });
});

describe('infojobsHandler.parseDetailPage', () => {
  const html = fixture('infojobs-detail.html');

  it("reads title and company off the posting's header", () => {
    const parsed = infojobsHandler.parseDetailPage!(html);
    expect(parsed.title).toBe(
      'Desarrollador/a Senior React | Arquitectura Front-end | TypeScript-Teletrabajo 100%',
    );
    expect(parsed.company).toBe('Maple Meadow');
  });

  it('reads the description and then the requirements, without the facts below them', () => {
    const text = markdownToText(infojobsHandler.parseDetailPage!(html).description!);
    expect(text).toMatch(/^Desde Maple Meadow buscamos un\/a Desarrollador\/a Senior React/);
    expect(text).toContain('Experiencia mínima de 5 años desarrollando aplicaciones con React');
    expect(text).toMatch(/Estudios mínimos\s+Ciclo Formativo Grado Medio/);
    expect(text).toContain('Java, Spring Boot, API development, PostgreSQL');
    expect(text.indexOf('Desde Maple Meadow')).toBeLessThan(text.indexOf('Estudios mínimos'));
    expect(text).not.toContain('Vacantes');
    expect(text).not.toContain('inscritos a esta oferta');
  });

  // The header's date only: each "similar offers" card carries its own.
  it("reads the header's relative date in a form the date reader takes", () => {
    expect(infojobsHandler.parseDetailPage!(html).date).toBe('5 days ago');
    const date = (published: string) =>
      infojobsHandler.parseDetailPage!(header(['Madrid (Madrid)'], published)).date;
    expect(date('Hace 10h')).toBe('10 hours ago');
    expect(date('Hace 30m')).toBe('30 minutes ago');
  });

  it("reads an older posting's day and Spanish month name", () => {
    const date = (published: string) =>
      infojobsHandler.parseDetailPage!(header(['Madrid (Madrid)'], published)).date;
    expect(date('09 sept')).toBe('9 September');
    expect(date('16 oct')).toBe('16 October');
    expect(date('3 ene')).toBe('3 January');
    expect(date('mañana')).toBeUndefined();
  });
});

describe('infojobsHandler.parseWorkTypes', () => {
  const parse = (page: string) => infojobsHandler.parseWorkTypes!(page);

  it("reads the arrangement in the posting's header", () => {
    expect(parse(fixture('infojobs-detail.html'))).toEqual(['remote']);
    expect(parse(fixture('infojobs-detail-hybrid.html'))).toEqual(['hybrid']);
    expect(parse(header(['Zaldibar (Vizcaya/Bizkaia)', 'Presencial']))).toEqual(['on-site']);
  });

  // The search's "Sin especificar": the header leaves the item out, whatever the title says.
  it('reads a header without an arrangement as unknown', () => {
    expect(parse(fixture('infojobs-detail-unstated.html'))).toEqual([]);
  });

  it('does not read the arrangement out of the description', () => {
    const prose =
      '<div class="ij-EnrichedTextArea-paragraph"><p>Solo teletrabajo</p><p>Híbrido</p></div>';
    expect(parse(header(['Madrid (Madrid)', 'Salario no disponible']) + prose)).toEqual([]);
  });
});

describe('infojobsHandler.parseLocation', () => {
  it("reads the place at the head of the posting's facts", () => {
    expect(infojobsHandler.parseLocation!(fixture('infojobs-detail.html'))).toBe(
      'Alcobendas (Madrid)',
    );
    expect(infojobsHandler.parseLocation!(fixture('infojobs-detail-hybrid.html'))).toBe(
      'Barcelona (Barcelona)',
    );
  });

  it('reads a page without the facts row as no location', () => {
    expect(infojobsHandler.parseLocation!('<h1>UI Engineer</h1>')).toBeNull();
  });
});
