import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { tecnoempleoHandler } from '#src/handlers/tecnoempleo.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 and scrubbed, so names and the postings' own ids are mocks. The list is the
// served search below; the postings are what fetchPageHttp hands the parsers.
const SEARCH = 'https://www.tecnoempleo.com/ofertas-trabajo/?te=frontend&en_remoto=,1,';
const POSTING =
  'https://www.tecnoempleo.com/senior-frontend-developer-react-go-opal-zephyr/javascript-typescript/rf-16488726506bb1aad057';

const locationRow = (value: string) =>
  `<ul><li class="list-item clearfix border-bottom py-2"><span class="float-end">${value}</span>` +
  '<div class="badge"><i class="fi fi-pin"></i></div><span class="d-inline-block px-2">Ubicación</span></li>' +
  '<li class="list-item clearfix border-bottom py-2"><span class="float-end">Programador</span>' +
  '<span class="d-inline-block px-2">Categoría</span></li></ul>';

describe('the tecnoempleo registry entry', () => {
  it('takes the search, on either path, and the postings', () => {
    expect(getHandler(SEARCH)).toBe(tecnoempleoHandler);
    expect(getHandler('https://www.tecnoempleo.com/busqueda-empleo.php?te=frontend')).toBe(
      tecnoempleoHandler,
    );
    expect(getHandler(POSTING)).toBe(tecnoempleoHandler);
  });

  it("leaves the board's company pages and other sites naming it to the generic handler", () => {
    for (const url of [
      'https://www.tecnoempleo.com/hazel-anchor/re-188942',
      'https://www.tecnoempleo.com/amber-heron-trabajo',
      'https://example.com/out?to=https://www.tecnoempleo.com/a/b/rf-16488726506bb1aad057',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('tecnoempleoHandler.parseListPageLinks', () => {
  const parse = (html: string) => tecnoempleoHandler.parseListPageLinks!(html, SEARCH);

  it("reads the search's 19 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('tecnoempleo-list.html'));
    expect(links).toHaveLength(19);
    expect(links[0]).toBe(
      'https://www.tecnoempleo.com/senior-frontend-developer-react-go-opal-zephyr/javascript-typescript/rf-16488726506bb1aad057',
    );
    expect(links.at(-1)).toBe(
      'https://www.tecnoempleo.com/desarrollador-full-stack-java-onyx-quarry/bootstrap-html5/rf-c0f49686f3f0d342c76c',
    );
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/www\.tecnoempleo\.com\/[^/]+\/[^/]+\/rf-[0-9a-f]+$/);
    }
  });

  // A trailing slash answers 404 (checked 2026-10-24), and the share links carry utm tracking.
  it('drops the query, the fragment and a trailing slash, and keeps a posting once', () => {
    const html = [
      '/a-b/c/rf-0123456789abcdef0123?utm_source=x',
      'https://www.tecnoempleo.com/a-b/c/rf-0123456789abcdef0123/',
      'https://tecnoempleo.com/a-b/c/rf-0123456789abcdef0123#top',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual(['https://www.tecnoempleo.com/a-b/c/rf-0123456789abcdef0123']);
  });

  it('skips company pages, the pager, facets and other hosts', () => {
    const html = [
      '/hazel-anchor/re-188942',
      '/amber-heron-trabajo',
      '/ofertas-trabajo/?te=frontend&pagina=2',
      '/ofertas-trabajo/react',
      'https://blog.tecnoempleo.com/a/b/rf-0123456789abcdef0123',
      'https://example.com/a/b/rf-0123456789abcdef0123',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('tecnoempleoHandler.parseDetailPage', () => {
  const html = fixture('tecnoempleo-detail.html');

  it('reads title, company and date off the JSON-LD', () => {
    const parsed = tecnoempleoHandler.parseDetailPage!(html);
    expect(parsed.title).toBe('Senior Frontend Developer - React / Go');
    expect(parsed.company).toBe('Opal Zephyr');
    expect(parsed.date).toBe('2026-10-23');
  });

  // The JSON-LD copy drops every comma and line break of the posting.
  it('reads the rendered description, punctuation and breaks kept, without its heading', () => {
    const text = markdownToText(tecnoempleoHandler.parseDetailPage!(html).description!);
    expect(text).toMatch(
      /^Buscamos un Senior Frontend Developer para incorporarse a un proyecto de desarrollo y evolución de aplicaciones web modernas, participando/,
    );
    expect(text).toMatch(/Redux Toolkit\.\nZustand\./);
    expect(text).toMatch(/excelencia en ingeniería de software\.$/);
    expect(text).not.toContain('Descripción de la oferta');
  });

  it('falls back to the JSON-LD description on a page without the rendered block', () => {
    const withoutBlock = html.replace(/itemprop="description"/, 'itemprop="gone"');
    const text = markdownToText(tecnoempleoHandler.parseDetailPage!(withoutBlock).description!);
    expect(text).toMatch(/^Buscamos un Senior Frontend Developer/);
  });
});

describe('tecnoempleoHandler.parseWorkTypes', () => {
  const parse = (page: string) => tecnoempleoHandler.parseWorkTypes!(page);

  it("reads the posting's Ubicación row", () => {
    expect(parse(fixture('tecnoempleo-detail.html'))).toEqual(['remote']);
    expect(parse(fixture('tecnoempleo-detail-hybrid.html'))).toEqual(['hybrid']);
  });

  it('maps each arrangement the board offers', () => {
    expect(parse(locationRow('100% En remoto'))).toEqual(['remote']);
    expect(parse(locationRow('<a href="/ofertas-trabajo/madrid">Madrid</a> (Híbrido)'))).toEqual([
      'hybrid',
    ]);
    expect(parse(locationRow('<a href="/ofertas-trabajo/madrid">Madrid</a> (Presencial)'))).toEqual(
      ['on-site'],
    );
  });

  // "Sin especificar" on the search facet: the row shows the city and country only.
  it('reads an unstated arrangement, and a page without the row, as unknown', () => {
    expect(parse(locationRow('<a href="/ofertas-trabajo/sevilla">Sevilla</a> - España'))).toEqual(
      [],
    );
    expect(parse('<h1 itemprop="title">Frontend</h1>')).toEqual([]);
  });

  it('does not read the arrangement out of the description', () => {
    const prose = '<div itemprop="description"><div>Trabajo 100% En remoto o (Híbrido)</div></div>';
    expect(parse(prose + locationRow('<a href="/x">Madrid</a> - España'))).toEqual([]);
  });
});

describe('tecnoempleoHandler.parseLocation', () => {
  // The address is the employer's city, Madrid on a posting open anywhere in Spain.
  it('reads the country a remote posting is open to over the address', () => {
    expect(tecnoempleoHandler.parseLocation!(fixture('tecnoempleo-detail.html'))).toBe('Spain');
  });

  it('reads the address of a posting tied to a place', () => {
    expect(tecnoempleoHandler.parseLocation!(fixture('tecnoempleo-detail-hybrid.html'))).toBe(
      'Málaga, Málaga, ES',
    );
  });
});

describe('tecnoempleoHandler.shouldSkipDetail', () => {
  it('skips a page without a JobPosting, which a dead id lands on, and keeps a posting', () => {
    expect(tecnoempleoHandler.shouldSkipDetail!('<html><body><h1>404</h1></body></html>')).toBe(
      'closed',
    );
    expect(tecnoempleoHandler.shouldSkipDetail!(fixture('tecnoempleo-detail.html'))).toBeNull();
  });
});
