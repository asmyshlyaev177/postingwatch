import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { pracujHandler } from '#src/handlers/pracuj.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 in a headed Chromium past Cloudflare's challenge, scripts stripped as the
// fetcher's extractor strips them, then scrubbed: names and ids are mocks. SEARCH is where
// `?p=3` redirected.
const SEARCH =
  'https://www.pracuj.pl/praca/frontend;kw/ostatnich%203%20dni;p,3/praca%20zdalna;wm,home-office?sc=0';
const POSTING = 'https://www.pracuj.pl/praca/frontend-developer-m-f-warszawa,oferta,9892548853';

const workModesRow = (label: string, code = 'many') =>
  `<ul><li data-test="sections-benefit-work-modes-${code}"><div>${label}</div></li></ul>`;

describe('the pracuj.pl registry entry', () => {
  it('takes the searches and the postings', () => {
    expect(getHandler(SEARCH)).toBe(pracujHandler);
    expect(getHandler('https://www.pracuj.pl/praca/fullstack;kw?sc=0')).toBe(pracujHandler);
    expect(getHandler(POSTING)).toBe(pracujHandler);
  });

  it("leaves the board's other pages and other sites naming it to the generic handler", () => {
    for (const url of [
      'https://pracodawcy.pracuj.pl/company/57950053',
      'https://www.pracuj.pl/poradnik/jak-napisac-cv',
      'https://theprotocol.it/praca/frontend-developer',
      'https://example.com/redirect?to=www.pracuj.pl/praca/x,oferta,1',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('pracujHandler.parseListPageLinks', () => {
  const parse = (html: string) => pracujHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's postings in listing order, each once and without its tracking query", () => {
    const links = parse(fixture('pracuj-list.html'));
    expect(links).toHaveLength(48);
    expect(links[0]).toBe(
      'https://www.pracuj.pl/praca/zglos-sie-do-projektu-grant-warszawa,oferta,8563526155',
    );
    expect(links.at(-1)).toBe(
      'https://www.pracuj.pl/praca/senior-frontend-developer-next-js-react-warszawa-aleje-jerozolimskie-162,oferta,9726457278',
    );
    for (const link of links)
      expect(link).toMatch(/^https:\/\/www\.pracuj\.pl\/praca\/[^?#]+,oferta,\d+$/);
  });

  it('links a multi-location card, which carries no posting href, by its offer id', () => {
    const links = parse(fixture('pracuj-list.html'));
    expect(links).toContain('https://www.pracuj.pl/praca/oferta,oferta,1020006796');
    const html =
      '<div data-test="default-offer" data-test-offerid="77" data-test-location="multiple">' +
      '<a href="https://pracodawcy.pracuj.pl/company/5?pid=77&amp;multiple=true">Co</a></div>';
    expect(parse(html)).toEqual(['https://www.pracuj.pl/praca/oferta,oferta,77']);
  });

  it('skips employer profiles, searches and other hosts', () => {
    const html = [
      'https://pracodawcy.pracuj.pl/company/57950053?pid=1020006796',
      'https://www.pracuj.pl/praca/frontend;kw',
      'https://www.pracuj.pl/praca',
      'https://theprotocol.it/szczegoly/praca/frontend-developer-warszawa,oferta,1',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('pracujHandler.parseDetailPage', () => {
  const parsed = pracujHandler.parseDetailPage!(fixture('pracuj-detail.html'), POSTING);

  it('reads the title, the company the JSON-LD names as plain text, and the first publication', () => {
    expect(parsed.title).toBe('Frontend Developer (m/f)');
    expect(parsed.company).toBe('Willow Comet');
    expect(parsed.date).toBe('2026-09-28T13:15:30.297Z');
  });

  it('takes the description from the posting sections, the JSON-LD having none', () => {
    const text = markdownToText(parsed.description ?? '');
    expect(text).toContain('O projekcie');
    expect(text).toContain('Twój zakres obowiązków');
    expect(text).toContain('Nasze wymagania');
    expect(text).toContain('To oferujemy');
    expect(text).toContain('Angular');
    // The apply panel and the recommendation sidebar are not the posting.
    expect(text).not.toContain('Aplikuj');
    expect(parsed.description).toMatch(/\n/);
  });

  it('reads an English posting the same way', () => {
    const remote = pracujHandler.parseDetailPage!(fixture('pracuj-detail-remote.html'));
    expect(remote.title).toBe('(Remote) FullStack Developer (.NET + Angular) 3 months');
    expect(remote.company).toBe('Topaz Marsh sp. z o.o.');
    expect(markdownToText(remote.description ?? '')).toContain('Your responsibilities');
  });
});

describe('pracujHandler.parseWorkTypes', () => {
  const parse = (html: string) => pracujHandler.parseWorkTypes!(html);

  it('reads every work mode the posting lists, in Polish and in English', () => {
    expect(parse(fixture('pracuj-detail.html'))).toEqual(['remote', 'hybrid']);
    expect(parse(fixture('pracuj-detail-remote.html'))).toEqual(['remote']);
    expect(parse(fixture('pracuj-detail-onsite.html'))).toEqual(['on-site']);
    expect(parse(workModesRow('home office work, hybrid work'))).toEqual(['remote', 'hybrid']);
    expect(parse(workModesRow('praca stacjonarna, praca zdalna, praca hybrydowa'))).toEqual([
      'on-site',
      'remote',
      'hybrid',
    ]);
  });

  it('leaves mobile work and a page without the row unknown', () => {
    expect(parse(workModesRow('praca mobilna', 'mobile'))).toEqual([]);
    expect(parse('<p>praca zdalna</p>')).toEqual([]);
  });

  it('ignores the remote-work benefit, which is not a work mode', () => {
    expect(parse('<li data-test="list-item-benefit">możliwość pracy zdalnej</li>')).toEqual([]);
  });
});

describe('pracujHandler.parseLocation', () => {
  const parse = (name: string) => pracujHandler.parseLocation!(fixture(name));

  it('reads the workplace row where the posting names one, else the JSON-LD place', () => {
    expect(parse('pracuj-detail.html')).toBe('Cała Polska (praca zdalna)');
    expect(parse('pracuj-detail-remote.html')).toBe('Whole Poland (remote work)');
    expect(parse('pracuj-detail-onsite.html')).toBe('Poznań, wielkopolskie, Polska');
  });
});

describe('pracujHandler.shouldSkipDetail', () => {
  it('skips an expired posting, which still answers 200', () => {
    expect(pracujHandler.shouldSkipDetail!(fixture('pracuj-detail-expired.html'))).toBe('closed');
  });

  it('keeps a live posting', () => {
    for (const name of [
      'pracuj-detail.html',
      'pracuj-detail-remote.html',
      'pracuj-detail-onsite.html',
    ])
      expect(pracujHandler.shouldSkipDetail!(fixture(name)), name).toBeNull();
  });
});
