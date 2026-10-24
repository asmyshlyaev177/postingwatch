import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { duunitoriHandler } from '#src/handlers/duunitori.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 in a real browser (a plain fetch gets Cloudflare's 403 challenge), scripts
// removed and scrubbed, so names and ids are mocks. The list holds 11 results and 7 promoted cards.
const SEARCH = 'https://duunitori.fi/tyopaikat?haku=fullstack&order_by=date_posted';
const POSTING =
  'https://duunitori.fi/tyopaikat/tyo/sovelluskehittaja-application-developer-stsyo-39816004';

// A posting page's header and its JSON-LD, as the board renders both.
const postingPage = (header: string, posting: Record<string, unknown> = {}) =>
  `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: 'ohjelmistokehittäjä',
    datePosted: '2026-10-06T13:21:21.779968+00:00',
    description: 'Rakennamme verkkopalveluita Reactilla ja TypeScriptillä. '.repeat(3),
    hiringOrganization: { '@type': 'Organization', name: 'ei tietoa' },
    ...posting,
  })}</script>` +
  `<div id="main-content"><h1 class="text--break-word">Frontend-kehittäjä</h1>${header}` +
  `<p class="header__info"><span>Julkaistu 6.10.</span></p></div>`;

describe('the duunitori.fi registry entry', () => {
  it('takes the search and the postings', () => {
    expect(getHandler(SEARCH)).toBe(duunitoriHandler);
    expect(getHandler(POSTING)).toBe(duunitoriHandler);
    expect(getHandler('https://www.duunitori.fi/tyopaikat?haku=frontend')).toBe(duunitoriHandler);
  });

  it('leaves other sites naming it to the generic handler', () => {
    for (const url of [
      'https://example.com/redirect?to=https://duunitori.fi/tyopaikat/tyo/x-12345678',
      'https://notduunitori.fi/tyopaikat/tyo/x-12345678',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('duunitoriHandler.parseListPageLinks', () => {
  const parse = (html: string) => duunitoriHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 11 results in listing order, and none of its promoted cards", () => {
    const links = parse(fixture('duunitori-list.html'));
    expect(links).toHaveLength(11);
    expect(links[0]).toBe(
      'https://duunitori.fi/tyopaikat/tyo/ai-fullstack-developer-basalt-comet-oy-helsinki-sasca-12900581',
    );
    expect(links.at(-1)).toBe(
      'https://duunitori.fi/tyopaikat/tyo/senior-fullstack-developer-stshe-41331874',
    );
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/duunitori\.fi\/tyopaikat\/tyo\/[a-z0-9-]+-\d+$/);
    }
    expect(links.some((link) => link.includes('myyntiedustaja'))).toBe(false);
  });

  it('drops the query and lists a posting once', () => {
    const html = [
      '/tyopaikat/tyo/frontend-developer-scsom-12345678?utm_source=jobwatch',
      'https://duunitori.fi/tyopaikat/tyo/frontend-developer-scsom-12345678',
    ]
      .map((href) => `<a class="job-box__hover gtm-search-result" href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([
      'https://duunitori.fi/tyopaikat/tyo/frontend-developer-scsom-12345678',
    ]);
  });

  it('skips the favourite buttons, company pages and other hosts', () => {
    const html = [
      '/tyopaikat/tyo/frontend-developer-scsom-12345678/lisaa_suosikkeihin',
      '/tyopaikat/yritys/cedar-kestrel',
      '/tyopaikat/alue/helsinki',
      'https://example.com/tyopaikat/tyo/frontend-developer-scsom-12345678',
    ]
      .map((href) => `<a class="job-box__hover gtm-search-result" href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('duunitoriHandler.parseDetailPage', () => {
  it('reads the title off the heading, not the JSON-LD occupation', () => {
    const html = fixture('duunitori-detail.html');
    expect(html).toMatch(/"title": "ohjelmistokehitt/);
    expect(duunitoriHandler.parseDetailPage!(html).title).toBe(
      'Sovelluskehittäjä / Application Developer',
    );
  });

  it('reads the company as the header prints it, linked or not', () => {
    expect(duunitoriHandler.parseDetailPage!(fixture('duunitori-detail.html')).company).toBe(
      'Zinc Quarry Oy',
    );
    expect(
      duunitoriHandler.parseDetailPage!(fixture('duunitori-detail-english.html')).company,
    ).toBe('Hazel Harbor');
  });

  it('never reports the JSON-LD placeholder "ei tietoa" (no information)', () => {
    const page = postingPage(
      '<p class="header__info"><span><span>Cedar Kestrel</span></span>' +
        '<a href="/tyopaikat/alue/helsinki">- <span>Helsinki</span></a></p>',
    );
    expect(duunitoriHandler.parseDetailPage!(page).company).toBe('Cedar Kestrel');
  });

  it('reads the date off the JSON-LD', () => {
    expect(duunitoriHandler.parseDetailPage!(fixture('duunitori-detail.html')).date).toBe(
      '2026-09-21T21:00:01+00:00',
    );
  });

  it("reads the posting's own text, without the salary box or the recommendations", () => {
    const html = fixture('duunitori-detail.html');
    const text = markdownToText(duunitoriHandler.parseDetailPage!(html).description!);
    expect(text).toMatch(/^Etsimme Sovelluskehittäjän tehtävään henkilöä Kemiin ja Tornioon\./);
    expect(text).toMatch(/kehittämisestä ja ylläpidosta\.$/);
    expect(html).toContain('Katso myös nämä');
    expect(text).not.toContain('Katso myös nämä');
    expect(html).toContain('Muu | Other');
    expect(text).not.toContain('Muu | Other');
  });

  it('keeps the lists the rendered description carries', () => {
    const html = fixture('duunitori-detail-english.html');
    const description = duunitoriHandler.parseDetailPage!(html).description!;
    expect(description).toMatch(/^[-*] /m);
  });
});

describe('duunitoriHandler work types', () => {
  // The remote facet's "etätyö" tag sat on 7 of 9 postings read, 5 of them hybrid (2026-10-24).
  it('reads none', () => {
    expect(duunitoriHandler.parseWorkTypes).toBeUndefined();
  });
});

describe('duunitoriHandler.parseLocation', () => {
  it('reads the JSON-LD address', () => {
    expect(duunitoriHandler.parseLocation!(fixture('duunitori-detail.html'))).toBe('Tornio, FI');
  });

  it('reads the country alone when the street field holds prose', () => {
    const page = postingPage('', {
      jobLocation: {
        '@type': 'Place',
        address: {
          '@type': 'PostalAddress',
          streetAddress: 'Toivomme löytävämme uuden työkaverin ensisijaisesti pääkaupunkiseudulta',
          addressCountry: 'FI',
        },
      },
    });
    expect(duunitoriHandler.parseLocation!(page)).toBe('FI');
  });
});
