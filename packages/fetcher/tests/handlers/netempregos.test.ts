import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { getHandler } from '#src/handlers/index.js';
import { netempregosHandler } from '#src/handlers/netempregos.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24, decoded from ISO-8859-1 and scrubbed, so names and ids are mocks; scripts
// other than the JSON-LD are removed. The list is the "frontend" search (18 cards); the short
// list is a 2-result search, which the board pads with 8 "Ofertas de Emprego Semelhantes".
// The postings are what fetchPageHttp hands the parsers: a Teletrabalho posting listed under
// "( Todas as Zonas )", an office one in Lisboa, and a 2010 one the board no longer runs.
const ORIGIN = 'https://www.net-empregos.com';
const SEARCH = `${ORIGIN}/pesquisa-empregos.asp?chaves=frontend`;
const POSTING = `${ORIGIN}/11073771/frontend-developer-react/`;

describe('the net-empregos registry entry', () => {
  it('takes the search and the postings', () => {
    expect(getHandler(SEARCH)).toBe(netempregosHandler);
    expect(getHandler(POSTING)).toBe(netempregosHandler);
    expect(getHandler('https://net-empregos.com/pesquisa-empregos.asp?chaves=x')).toBe(
      netempregosHandler,
    );
  });

  it('leaves other sites naming it to the generic handler', () => {
    for (const url of [
      'https://example.com/redirect?to=https://www.net-empregos.com/11073771/x/',
      'https://www.net-empregos.com.example.com/11073771/x/',
      'https://empresa.net-empregos.com/LoginE.asp',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('netempregosHandler.parseListPageLinks', () => {
  const parse = (html: string) => netempregosHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 18 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('netempregos-list.html'));

    expect(links).toHaveLength(18);
    expect(links[0]).toBe(POSTING);
    expect(links[1]).toBe(`${ORIGIN}/19619401/fullstack-developer-java-angular-porto-hibrido/`);
    expect(links.at(-1)).toBe(
      `${ORIGIN}/94741953/senior-frontend-developer-react-m-f-hibrido-lisboa/`,
    );
    for (const link of links)
      expect(link).toMatch(/^https:\/\/www\.net-empregos\.com\/\d+\/[^/]+\/$/);
  });

  it('leaves out the similar postings a short result page appends', () => {
    expect(parse(fixture('netempregos-list-short.html'))).toEqual([
      `${ORIGIN}/59663891/cloud-automation-developer/`,
      `${ORIGIN}/46540935/procuramos-developer-full-stack-com-forte-dominio-de-ia/`,
    ]);
  });

  it('keeps the slug, since an id alone opens a keyword search for the number', () => {
    const html =
      '<div class="job-item"><a href=/123456/web-developer/>t</a><a href="/123456/">x</a></div>';

    expect(parse(html)).toEqual([`${ORIGIN}/123456/web-developer/`]);
  });
});

describe('netempregosHandler.parseDetailPage', () => {
  it('reads the posting out of its JSON-LD, raw tabs and all', () => {
    const page = netempregosHandler.parseDetailPage!(fixture('netempregos-detail.html'));

    expect(page.title).toBe('Flutter Developer - Remote From Portugal');
    expect(page.company).toBe('Slate Thistle');
    expect(page.description).toContain(
      'Minimum 2 years of hands-on experience with Flutter and Dart',
    );
    expect(page.description).toContain('Flexibility, with remote and hybrid work options');
  });

  it('dates a posting by its day only, since the time is the clock at the fetch', () => {
    const remote = netempregosHandler.parseDetailPage!(fixture('netempregos-detail.html'));
    const office = netempregosHandler.parseDetailPage!(fixture('netempregos-detail-office.html'));

    expect(remote.date).toBe('2026-10-23');
    expect(office.date).toBe('2026-10-24');
  });

  it('reads a Portuguese posting with its accents intact', () => {
    const page = netempregosHandler.parseDetailPage!(fixture('netempregos-detail-office.html'));

    expect(page.title).toBe('Frontend Developer (React)');
    expect(page.company).toBe('FLINT ZEPHYR');
    expect(page.description).toContain('Domínio de TypeScript');
    expect(page.description).toContain('Regime: Presencial (Flexível)');
  });
});

describe('netempregosHandler.parseWorkTypes', () => {
  it('confirms remote on a Teletrabalho posting', () => {
    expect(netempregosHandler.parseWorkTypes!(fixture('netempregos-detail.html'))).toEqual([
      'remote',
    ]);
  });

  it('leaves any other posting unknown, whatever its text says', () => {
    expect(netempregosHandler.parseWorkTypes!(fixture('netempregos-detail-office.html'))).toEqual(
      [],
    );
  });
});

describe('netempregosHandler.parseLocation', () => {
  it('reports a district in Portugal', () => {
    expect(netempregosHandler.parseLocation!(fixture('netempregos-detail-office.html'))).toBe(
      'Lisboa, Portugal',
    );
  });

  it('reports nothing for "( Todas as Zonas )", the zone a posting gets when it names none', () => {
    expect(netempregosHandler.parseLocation!(fixture('netempregos-detail.html'))).toBeNull();
  });

  it('reports an abroad zone as its country, and the unnamed one as nothing', () => {
    const page = (zone: string) =>
      `<script type="application/ld+json">{"@type":"JobPosting","jobLocation":{"address":{"addressLocality":"${zone}","addressCountry":"PT"}}}</script>`;

    expect(netempregosHandler.parseLocation!(page('Estrangeiro - Angola'))).toBe('Angola');
    expect(netempregosHandler.parseLocation!(page('Outros Locais - Estrangeiro'))).toBeNull();
  });
});

describe('netempregosHandler.shouldSkipDetail', () => {
  it('skips a posting the board no longer runs, which renders with no JSON-LD', () => {
    expect(netempregosHandler.shouldSkipDetail!(fixture('netempregos-detail-expired.html'))).toBe(
      'closed',
    );
  });

  it('keeps a live posting', () => {
    expect(netempregosHandler.shouldSkipDetail!(fixture('netempregos-detail.html'))).toBeNull();
    expect(
      netempregosHandler.shouldSkipDetail!(fixture('netempregos-detail-office.html')),
    ).toBeNull();
  });
});
