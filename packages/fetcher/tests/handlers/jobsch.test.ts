import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { jobschHandler } from '#src/handlers/jobsch.js';
import { factsFromPage } from '#src/scraper.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 from the search below and scrubbed, so names and ids are mocks. The list is
// the served page without its state blob, the posting what fetchPageHttp hands the parsers.
const SEARCH = 'https://www.jobs.ch/en/vacancies/?term=frontend&sort-by=date&publication-date=3';
const POSTING = 'https://www.jobs.ch/en/vacancies/detail/9f30bca5-a1c8-4a34-8551-eb2e1c043e23/';
const ID = '9f30bca5-a1c8-4a34-8551-eb2e1c043e23';

const anchors = (hrefs: string[]) => hrefs.map((href) => `<a href="${href}">x</a>`).join('');

describe('the jobs.ch registry entry', () => {
  it('takes the search and the postings in every interface language', () => {
    for (const url of [
      SEARCH,
      POSTING,
      'https://www.jobs.ch/de/stellenangebote/?term=frontend',
      `https://www.jobs.ch/de/stellenangebote/detail/${ID}/`,
      'https://www.jobs.ch/fr/offres-emplois/?term=frontend',
      `https://www.jobs.ch/fr/offres-emplois/detail/${ID}/`,
      `https://jobs.ch/en/vacancies/detail/${ID}/`,
    ]) {
      expect(getHandler(url), url).toBe(jobschHandler);
    }
  });

  it("leaves the board's other pages and other sites naming it to the generic handler", () => {
    for (const url of [
      'https://www.jobs.ch/en/companies/start/',
      'https://www.jobs.ch/en/salary/start/',
      `https://www.jobup.ch/fr/emplois/detail/${ID}/`,
      `https://example.com/redirect?to=https://www.jobs.ch/en/vacancies/detail/${ID}/`,
      `https://myjobs.ch/en/vacancies/detail/${ID}/`,
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('jobschHandler.parseListPageLinks', () => {
  const parse = (html: string) => jobschHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 20 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('jobsch-list.html'));
    expect(links).toHaveLength(20);
    expect(links[0]).toBe(
      'https://www.jobs.ch/en/vacancies/detail/035a2512-580c-41ab-bbb6-820016689ddf/',
    );
    expect(links.at(-1)).toBe(
      'https://www.jobs.ch/en/vacancies/detail/5f249ffb-a357-43c3-99a2-d1c0d0135df5/',
    );
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/www\.jobs\.ch\/en\/vacancies\/detail\/[0-9a-f-]{36}\/$/);
    }
  });

  // Each language path serves the same posting, translated where the employer wrote one.
  it('keys a posting by its id under the English path, once', () => {
    const html = anchors([
      `/de/stellenangebote/detail/${ID}/`,
      `https://www.jobs.ch/fr/offres-emplois/detail/${ID}/?source=serp`,
      `/en/vacancies/detail/${ID}`,
      `https://jobs.ch/en/vacancies/detail/${ID}/#apply`,
    ]);
    expect(parse(html)).toEqual([POSTING]);
  });

  it('skips the pager, saved jobs, job alerts, company pages, other boards and non-ids', () => {
    const html = anchors([
      '/en/vacancies/?term=frontend&page=2',
      '/en/vacancies/saved-jobs/',
      '/en/vacancies/job-alert/',
      `/en/companies/${ID}-birch-grove-ag/`,
      `https://www.jobup.ch/fr/emplois/detail/${ID}/`,
      '/en/vacancies/detail/not-a-posting/',
      `/en/vacancies/detail/${ID}/apply/`,
    ]);
    expect(parse(html)).toEqual([]);
  });
});

describe('jobschHandler.parseDetailPage', () => {
  const html = fixture('jobsch-detail.html');
  const withoutJsonLd = html.replace(
    /<script type="application\/ld\+json">[\s\S]*?<\/script>/g,
    '',
  );

  it('reads title, company, date and the whole description off the JSON-LD', () => {
    const parsed = jobschHandler.parseDetailPage!(html);
    expect(parsed.title).toBe('Web front-end developer (100%)');
    expect(parsed.company).toBe('Birch Grove AG');
    expect(parsed.date).toBe('2026-10-22T01:14:43+02:00');
    const text = markdownToText(parsed.description!);
    expect(text).toMatch(/^We are a preferred partner for discerning private clients/);
    expect(text).toMatch(/Start date immediate or by arrangement\./);
  });

  // The rendered body is the German original here while the JSON-LD carries the English version.
  it('reads the title and the rendered description off a page without JSON-LD', () => {
    expect(withoutJsonLd).not.toContain('application/ld+json');
    const parsed = jobschHandler.parseDetailPage!(withoutJsonLd);
    expect(parsed.title).toBe('Web front-end developer (100%)');
    const text = markdownToText(parsed.description!);
    expect(text).toMatch(/\nWir sind ein bevorzugter Partner/);
    expect(text).toMatch(/Stellenantritt per sofort oder nach Vereinbarung\./);
    expect(text).not.toContain('Others have also looked at');
  });
});

describe('a jobs.ch posting read end to end', () => {
  const TEXT = 'Frontend engineer, Vue and TypeScript. '.repeat(30);
  const site = { key: 'jobsch', name: 'jobs.ch', url: SEARCH, enabled: true };
  const read = (html: string) =>
    factsFromPage(
      site,
      POSTING,
      TEXT,
      { title: '', date: '', resolvedUrl: POSTING, html },
      jobschHandler,
    );

  it('carries the employer, date, place and description, and no work type', () => {
    const facts = read(fixture('jobsch-detail.html'));
    expect(facts).toMatchObject({
      title: 'Web front-end developer (100%)',
      company: 'Birch Grove AG',
      posted: '2026-10-22T01:14:43+02:00',
      location: 'Basel, CH',
    });
    expect(facts.description).toBeTruthy();
    expect(facts.workTypes).toBeUndefined();
  });

  // jobLocationType carries the employer profile's "Working from home" benefit, never TELECOMMUTE:
  // 9 of 22 postings carried it; 4 offered some home office in the text, 5 said nothing (2026-10-24).
  it('reads no work type off the "Working from home" benefit the JSON-LD files as jobLocationType', () => {
    const html = fixture('jobsch-detail.html').replace(
      '"@type":"JobPosting",',
      '"@type":"JobPosting","jobLocationType":"Working from home",',
    );
    expect(html).toContain('"jobLocationType":"Working from home"');
    expect(read(html).workTypes).toBeUndefined();
  });
});

describe('jobschHandler.shouldSkipDetail', () => {
  it('skips a page without a JobPosting, which a dead id lands on, and keeps a posting', () => {
    expect(jobschHandler.shouldSkipDetail!('<html><body><h1>404</h1></body></html>')).toBe(
      'closed',
    );
    expect(jobschHandler.shouldSkipDetail!(fixture('jobsch-detail.html'))).toBeNull();
  });
});
