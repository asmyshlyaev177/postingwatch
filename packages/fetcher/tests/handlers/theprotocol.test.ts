import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { theprotocolHandler } from '#src/handlers/theprotocol.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 in a headed Chromium past Cloudflare's challenge, scripts but the JSON-LD
// stripped as the fetcher's extractors strip them, then scrubbed: names are mocks.
const SEARCH = 'https://theprotocol.it/filtry/zdalna;rw?kw=frontend&sort=date';
const POSTING =
  'https://theprotocol.it/szczegoly/praca/ux-designer-gliwice-chorzowska-50,oferta,52a571a3-4688-e6b8-6fd0-4e7b8536e832';

const workModes = (labels: string) => `<span data-test="content-workModes">${labels}</span>`;

describe('the theprotocol.it registry entry', () => {
  it('takes the searches and the postings', () => {
    expect(getHandler(SEARCH)).toBe(theprotocolHandler);
    expect(getHandler('https://theprotocol.it/filtry/frontend;sp/zdalna;rw')).toBe(
      theprotocolHandler,
    );
    expect(getHandler('https://theprotocol.it/praca?kw=fullstack')).toBe(theprotocolHandler);
    expect(getHandler(POSTING)).toBe(theprotocolHandler);
  });

  it("leaves the board's other pages and other sites naming it to the generic handler", () => {
    for (const url of [
      'https://theprotocol.it/firmy-it',
      'https://blog.theprotocol.it/rekrutacja-it',
      'https://hr.theprotocol.it/',
      'https://example.com/redirect?to=theprotocol.it/szczegoly/praca/x,oferta,1',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('theprotocolHandler.parseListPageLinks', () => {
  const parse = (html: string) => theprotocolHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's postings in listing order, each once and without its tracking query", () => {
    const links = parse(fixture('theprotocol-list.html'));
    expect(links).toHaveLength(37);
    expect(links[0]).toBe(
      'https://theprotocol.it/szczegoly/praca/react-developer-k-m-n-warszawa,oferta,d5a6a82f-fd8d-08dc-1256-dcf6acbf3302',
    );
    expect(links.at(-1)).toBe(
      'https://theprotocol.it/szczegoly/praca/fullstack-developer-python-react-warszawa-jana-nowaka-jezioranskiego-53a,oferta,69b325c4-a8ec-1f14-e44f-fcbf991addf8',
    );
    for (const link of links)
      expect(link).toMatch(
        /^https:\/\/theprotocol\.it\/szczegoly\/praca\/[^?#/]+,oferta,[\da-f-]{36}$/,
      );
  });

  it('skips searches, filter chips, company pages and other hosts', () => {
    const html = [
      '/praca?kw=frontend+developer',
      '/filtry/javascript;t',
      '/firmy-it',
      'https://www.pracuj.pl/praca/frontend-developer-warszawa,oferta,9726457278',
      'https://blog.theprotocol.it/szczegoly/praca/x,oferta,d5a6a82f-fd8d-08dc-1256-dcf6acbf3302',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('theprotocolHandler.parseDetailPage', () => {
  const parsed = theprotocolHandler.parseDetailPage!(fixture('theprotocol-detail.html'), POSTING);

  it('reads the title, the company the JSON-LD names as plain text, and the publication date', () => {
    expect(parsed.title).toBe('UX Designer');
    expect(parsed.company).toBe('Granite Ridge sp. z o.o.');
    expect(parsed.date).toBe('2026-10-22T12:08:08.923Z');
  });

  it('takes every posting section, including the ones the JSON-LD leaves out', () => {
    const text = markdownToText(parsed.description ?? '');
    for (const heading of [
      'O projekcie',
      'Twój zakres obowiązków',
      'Nasze wymagania',
      'Tak organizujemy naszą pracę',
      'To oferujemy',
      'Benefity',
    ])
      expect(text, heading).toContain(heading);
    // The employer profile, recruitment stages, apply panel and "more" toggles are not the posting.
    expect(text).not.toContain('Zaczynaliśmy w kilkuosobowym składzie');
    expect(text).not.toContain('Etapy rekrutacji');
    expect(text).not.toContain('Aplikuj');
    expect(text).not.toMatch(/\bwięcej\b/);
    expect(parsed.description).toMatch(/\n/);
  });

  it('reads an English posting the same way', () => {
    const remote = theprotocolHandler.parseDetailPage!(fixture('theprotocol-detail-remote.html'));
    expect(remote.title).toBe('Full-Stack Engineer (React/Node.js) – Media & AdTech');
    expect(remote.company).toBe('Juniper Zephyr');
    const text = markdownToText(remote.description ?? '');
    expect(text).toContain('About the project');
    expect(text).toContain('Your responsibilities');
    expect(text).not.toMatch(/\bmore\s*$/m);
    // The work-style tags are separate items, not one glued word.
    expect(remote.description).toMatch(/in house\s+-\s+agile/);
  });
});

describe('theprotocolHandler.parseWorkTypes', () => {
  const parse = (html: string) => theprotocolHandler.parseWorkTypes!(html);

  it('reads every work mode the posting lists, in Polish and in English', () => {
    expect(parse(fixture('theprotocol-detail.html'))).toEqual(['remote', 'hybrid']);
    expect(parse(fixture('theprotocol-detail-remote.html'))).toEqual(['remote']);
    expect(parse(fixture('theprotocol-detail-onsite.html'))).toEqual(['on-site']);
    expect(parse(workModes(' zdalna •  stacjonarna'))).toEqual(['remote', 'on-site']);
    expect(parse(workModes('remote • hybrid'))).toEqual(['remote', 'hybrid']);
  });

  it('leaves an unknown label and a page without the row unknown', () => {
    expect(parse(workModes('mobilna'))).toEqual([]);
    expect(parse('<p>praca zdalna</p>')).toEqual([]);
  });
});

describe('theprotocolHandler.parseLocation', () => {
  it('reads the JSON-LD place, and none for a remote-only posting, whose place is the employer seat', () => {
    const parse = (name: string) => theprotocolHandler.parseLocation!(fixture(name));
    expect(parse('theprotocol-detail.html')).toBe('Gliwice, śląskie, Polska');
    expect(parse('theprotocol-detail-onsite.html')).toEqual(expect.any(String));
    expect(parse('theprotocol-detail-remote.html')).toBeNull();
  });
});

describe('theprotocolHandler.shouldSkipDetail', () => {
  it('skips an offer id the board does not know, which answers 200 with a not-found heading', () => {
    expect(theprotocolHandler.shouldSkipDetail!(fixture('theprotocol-detail-missing.html'))).toBe(
      'closed',
    );
  });

  it('keeps a live posting', () => {
    for (const name of [
      'theprotocol-detail.html',
      'theprotocol-detail-remote.html',
      'theprotocol-detail-onsite.html',
    ])
      expect(theprotocolHandler.shouldSkipDetail!(fixture(name)), name).toBeNull();
  });
});
