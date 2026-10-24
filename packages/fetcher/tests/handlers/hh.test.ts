import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { hhHandler } from '#src/handlers/hh.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 from the search below; scrubbed, so names and ids are mocks. The list is the
// hydrated page a browser reads (50 cards; the served HTML renders 20), the posting what
// fetchPageHttp hands the parsers, both without their state blob.
const SEARCH =
  'https://hh.ru/search/vacancy?text=Frontend&schedule=remote&order_by=publication_time&search_period=3';

const formatsPage = (formats: string) =>
  `<div data-qa="work-formats-text"><dl><dt>Формат работы: </dt><dd>${formats}</dd></dl></div>`;

describe('the hh.ru registry entry', () => {
  it('takes the search and the postings, on any regional host', () => {
    expect(getHandler(SEARCH)).toBe(hhHandler);
    expect(getHandler('https://hh.ru/vacancy/123456789')).toBe(hhHandler);
    expect(getHandler('https://spb.hh.ru/vacancy/123456789?hhtmFrom=vacancy_search_list')).toBe(
      hhHandler,
    );
  });

  it("leaves the board's other pages and other sites naming it to the generic handler", () => {
    for (const url of [
      'https://hh.ru/employer/1234567',
      'https://hh.ru/vacancies/udalennaya_rabota',
      'https://example.com/redirect?to=hh.ru/vacancy/123456789',
      'https://ohh.ru/vacancy/123456789',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('hhHandler.parseListPageLinks', () => {
  const parse = (html: string) => hhHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 50 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('hh-list.html'));
    expect(links).toHaveLength(50);
    expect(links[0]).toBe('https://hh.ru/vacancy/926896772');
    expect(links.at(-1)).toBe('https://hh.ru/vacancy/873590430');
    for (const link of links) expect(link).toMatch(/^https:\/\/hh\.ru\/vacancy\/\d+$/);
  });

  it('keys a posting by its id alone, on the main host, once', () => {
    const html = [
      '/vacancy/123456789?query=Frontend&hhtmFrom=vacancy_search_list',
      'https://spb.hh.ru/vacancy/123456789',
      'https://hh.ru/vacancy/123456789/',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual(['https://hh.ru/vacancy/123456789']);
  });

  it('skips the reply form, the pager, the catalogue, employers and other hosts', () => {
    const html = [
      '/applicant/vacancy_response?vacancyId=123456789',
      '/search/vacancy?text=Frontend&page=1',
      '/vacancies/udalennaya_rabota',
      '/employer/1234567',
      'https://hh.kz/vacancy/123456789',
      '/vacancy/123456789/similar',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('hhHandler.parseDetailPage', () => {
  const html = fixture('hh-detail.html');
  const parse = (page: string) => hhHandler.parseDetailPage!(page);
  const withoutJsonLd = html.replace(
    /<script type="application\/ld\+json">[\s\S]*?<\/script>/g,
    '',
  );

  it('reads title, company, date and the whole description off the JSON-LD', () => {
    const parsed = parse(html);
    expect(parsed.title).toBe('.NET разработчик Middle+/Senior');
    expect(parsed.company).toBe('Birch Atlas');
    expect(parsed.date).toBe('2026-10-23T17:33:42.068+03:00');
    const text = markdownToText(parsed.description!);
    expect(text).toMatch(/^Привет! Мы команда Birch Atlas\./);
    expect(text).toMatch(/какие проекты сможем запустить вместе:\)$/);
  });

  it('reads the title, company and description off the page without JSON-LD', () => {
    expect(withoutJsonLd).not.toContain('application/ld+json');
    const parsed = parse(withoutJsonLd);
    expect(parsed.title).toBe('.NET разработчик Middle+/Senior');
    expect(parsed.company).toBe('ООО Birch Atlas');
    const text = markdownToText(parsed.description!);
    expect(text).toMatch(/^Привет! Мы команда Birch Atlas\./);
    expect(text).toMatch(/какие проекты сможем запустить вместе:\)$/);
  });

  // The page's "Ключевые навыки" and "Задайте вопрос работодателю" blocks follow the posting.
  it('leaves the skills list and the question form out of the description', () => {
    for (const page of [html, withoutJsonLd]) {
      const description = parse(page).description!;
      expect(page).toContain('Задайте вопрос работодателю');
      expect(description).not.toContain('Задайте вопрос работодателю');
      expect(description).not.toContain('Ключевые навыки');
    }
  });
});

describe('hhHandler.parseWorkTypes', () => {
  const parse = (page: string) => hhHandler.parseWorkTypes!(page);

  it('reads every format the posting states, in its order', () => {
    expect(parse(fixture('hh-detail.html'))).toEqual(['on-site', 'remote', 'hybrid']);
  });

  it('maps each format', () => {
    expect(parse(formatsPage('удалённо'))).toEqual(['remote']);
    expect(parse(formatsPage('удаленно или&nbsp;гибрид'))).toEqual(['remote', 'hybrid']);
    expect(parse(formatsPage('на&nbsp;месте работодателя'))).toEqual(['on-site']);
  });

  it('reads a travelling role, and a page without the field, as unknown', () => {
    expect(parse(formatsPage('разъездной'))).toEqual([]);
    expect(parse('<h1 data-qa="vacancy-title">Frontend</h1>')).toEqual([]);
  });
});

describe('hhHandler.parseLocation', () => {
  it("reads the JSON-LD address, the employer's city", () => {
    expect(hhHandler.parseLocation!(fixture('hh-detail.html'))).toBe('Москва, Москва, RU');
  });
});

describe('hhHandler.shouldSkipDetail', () => {
  it('skips a page without a JobPosting, which a dead id lands on, and keeps a posting', () => {
    expect(hhHandler.shouldSkipDetail!('<html><body><h1>404</h1></body></html>')).toBe('closed');
    expect(hhHandler.shouldSkipDetail!(fixture('hh-detail.html'))).toBeNull();
  });
});
