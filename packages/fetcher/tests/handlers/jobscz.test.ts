import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { jobsczHandler } from '#src/handlers/jobscz.js';
import { factsFromPage } from '#src/scraper.js';
import { domTimeline } from '#tests/fake-dom.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 through a Czech VPN exit and scrubbed, so names and ids are mocks. Scripts are
// removed, as the browser's extractors remove them. jobscz-detail is a posting jobs.cz renders
// itself; the two -career pages are postings whose /rpd/ link redirected to the employer's career
// site on a jobs.cz subdomain, saved once its widget had drawn them.
const SEARCH = 'https://www.jobs.cz/prace/?q%5B%5D=full%20stack&arrangement=work-mostly-from-home';
const POSTING = 'https://www.jobs.cz/rpd/4823168308/';
const CAREER_SITE = 'https://zinc-tundra.jobs.cz/vacancy-detail?r=detail&id=3920417756&rps=0';
const CAREER_SITE_CS = 'https://indigo-prairie.jobs.cz/detail-pozice?r=detail&id=3184620593&rps=0';

const anchors = (hrefs: string[]) => hrefs.map((href) => `<a href="${href}">x</a>`).join('');

const TEXT = 'Frontend engineer, React and TypeScript. '.repeat(30);
const site = { key: 'jobscz', name: 'jobs.cz', url: SEARCH, enabled: true };
// The landed URL picks the parser, as it does for a fetched posting.
const read = (html: string, landedUrl: string) =>
  factsFromPage(site, POSTING, TEXT, { title: '', date: '', resolvedUrl: landedUrl, html });

describe('the jobs.cz registry entry', () => {
  it('takes the search, the postings and the career-site postings they redirect to', () => {
    for (const url of [
      SEARCH,
      POSTING,
      'https://jobs.cz/rpd/4823168308/',
      'https://www.jobs.cz/fp/aspen-ridge-5591518/4823168308/?searchId=x',
      CAREER_SITE,
      CAREER_SITE_CS,
      'https://aspen-ridge.jobs.cz/pd/4823168308/?rps=0&searchId=',
    ]) {
      expect(getHandler(url), url).toBe(jobsczHandler);
    }
  });

  it("leaves other sites naming it, jobs.ch and a career site's other pages to other handlers", () => {
    for (const url of [
      'https://example.com/redirect?to=https://www.jobs.cz/rpd/4823168308/',
      'https://www.notjobs.cz/rpd/4823168308/',
      'https://zinc-tundra.jobs.cz/volna-mista/',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
    expect(getHandler('https://www.jobs.ch/en/vacancies/?term=frontend').name).toBe('jobsch');
  });
});

describe('jobsczHandler.parseListPageLinks', () => {
  const parse = (html: string) => jobsczHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 11 result cards in listing order, keyed by id", () => {
    const links = parse(fixture('jobscz-list.html'));
    expect(links).toHaveLength(11);
    expect(links[0]).toBe(POSTING);
    expect(links.at(-1)).toBe('https://www.jobs.cz/rpd/2859065325/');
    for (const link of links) expect(link).toMatch(/^https:\/\/www\.jobs\.cz\/rpd\/\d+\/$/);
  });

  // Without the trailing slash the board answers 301 to the slashed form (2026-10-24).
  it('drops the search tracking, keeps the trailing slash and lists a posting once', () => {
    const html = anchors([
      'https://www.jobs.cz/rpd/4823168308/?searchId=abc&rps=233',
      '/rpd/4823168308',
      '//www.jobs.cz/rpd/4823168308/',
    ]);
    expect(parse(html)).toEqual([POSTING]);
  });

  it('skips company profiles, the sign-in redirect and other hosts', () => {
    const html = anchors([
      'https://www.jobs.cz/fp/aspen-ridge-5591518/prace/',
      '/prihlasit-se/?ref=https://www.jobs.cz/rpd/4823168308/',
      '/prace/?q%5B0%5D=frontend&page=2',
      'https://www.example.com/rpd/4823168308/',
    ]);
    expect(parse(html)).toEqual([]);
  });
});

describe('a posting jobs.cz renders itself', () => {
  const facts = read(fixture('jobscz-detail.html'), POSTING);

  it('carries the title, employer and office address, and no date or work type', () => {
    expect(facts).toMatchObject({
      title: 'SENIOR FRONTEND VÝVOJÁŘ',
      company: 'Onyx Anchor',
      location: 'K pérovně 945/7, Praha – Hostivař',
    });
    expect(facts.posted).toBeUndefined();
    expect(facts.workTypes).toBeUndefined();
  });

  it("is described by the employer's introduction and the posting, not the benefit list", () => {
    const text = markdownToText(facts.description ?? '');
    expect(text).toMatch(/^Jsme společnost Onyx Anchor/);
    expect(text).toContain('Pracovní nabídka');
    expect(text).toContain('Výbornou znalost TypeScriptu');
    expect(text).not.toContain('Kafetérie');
    expect(text).not.toContain('Cookies');
  });

  // The "Práce převážně z domova" tick sat on 14 postings of a remote-filtered search: 4 also
  // ticked "Možnost občasné práce z domova", 5 said hybrid in the text, 1 said remote (2026-10-24).
  it('reads no work type off the home-office ticks in its benefit list', () => {
    const html = fixture('jobscz-detail.html');
    expect(html).toContain('Práce převážně z domova');
    expect(html).toContain('Možnost občasné práce z domova');
    expect(jobsczHandler.parseWorkTypes).toBeUndefined();
  });
});

describe("a posting on the employer's career site", () => {
  it('reads the employer and address from the info list', () => {
    const facts = read(fixture('jobscz-detail-career.html'), CAREER_SITE);
    expect(facts).toMatchObject({
      title: 'Senior Frontend Developer (Angular)',
      company: 'Zinc Tundra',
      location: 'Pikrtova 1737/1a, 14000, Praha - Nusle, Praha, Česká republika',
    });
    const text = markdownToText(facts.description ?? '');
    expect(text).toContain('strong Angular expertise');
    expect(text).toContain('This is not a fully remote position.');
    expect(text).not.toContain('Accept all');
  });

  it('reads the employer off the page title and the address off the header, where it has no info list', () => {
    const facts = read(fixture('jobscz-detail-career-hero.html'), CAREER_SITE_CS);
    expect(facts).toMatchObject({
      title: 'Full-stack Software Engineer (m/f) – Digitální investiční platforma (CEE)',
      company: 'Indigo Prairie',
      location: 'Hvězdova 1716/2b, 14000 Praha - Nusle',
    });
    expect(markdownToText(facts.description ?? '')).toContain('Máš full-stack přesah');
  });

  const careerPage = (ogTitle: string, header: string) =>
    `<html><head><meta property="og:title" content="${ogTitle}"></head><body>` +
    `<div id="vacancy-detail">${header}<div class="cp-detail__content"><p>${TEXT}</p></div></div>` +
    '</body></html>';

  it('reads the employer wherever the title puts it, around the "Detail pozice" label', () => {
    const companyOf = (ogTitle: string) =>
      read(careerPage(ogTitle, '<h1>Java Developer</h1>'), CAREER_SITE_CS).company;
    expect(companyOf('Java Developer - Detail pozice | Aspen Ridge')).toBe('Aspen Ridge');
    expect(companyOf('Aspen Ridge | Java Developer - Vacancy detail')).toBe('Aspen Ridge');
    expect(companyOf('Java Developer - Aspen Ridge')).toBe('Aspen Ridge');
    expect(companyOf('Java Developer - Detail pozice')).toBeUndefined();
  });

  it('reads the region under the title, or the map link, where a site prints only that', () => {
    const locationOf = (header: string) =>
      read(careerPage('Java Developer | Aspen Ridge', header), CAREER_SITE_CS).location;
    expect(
      locationOf(
        '<h1 class="hero__title">Java Developer</h1><h2 class="hero__promo">Hlavní město Praha</h2>',
      ),
    ).toBe('Hlavní město Praha');
    expect(
      locationOf(
        '<h1>Java Developer</h1><ul class="cp-detail__info"><li><a href="https://www.google.com/maps/dir//V%20parku">' +
          '<span class="u-vhide">Location:</span> V parku 2308/10, 14800 Praha - Chodov</a></li></ul>',
      ),
    ).toBe('V parku 2308/10, 14800 Praha - Chodov');
  });
});

describe('jobsczHandler.waitForDetailContent', () => {
  // Career sites draw the posting from a GraphQL widget 1.7-4.3 s after the redirect lands
  // (5 of 6 postings, 2026-10-24), behind a "Načítám..." placeholder.
  it("holds out for a career site's posting past its loading shell", async () => {
    const shell = { body: 9_000, '#vacancy-detail': 11 };
    const posting = { body: 30_000, '#vacancy-detail': 5_896, '.cp-detail__content': 3_644 };
    const evaluate = domTimeline([shell, shell, shell, shell, posting]);
    await jobsczHandler.waitForDetailContent!(evaluate);
    expect(evaluate.mock.calls.length).toBeGreaterThanOrEqual(6);
  });
});
