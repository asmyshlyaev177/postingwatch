import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { getHandler } from '#src/handlers/index.js';
import { jobatHandler } from '#src/handlers/jobat.js';
import { factsFromPage } from '#src/scraper.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 in a browser and scrubbed, so names and ids are mocks. The list is the
// rendered search with scripts removed; a posting is what the browser keeps of it: <title>,
// og:title and the #jobdetail pane (`detailHtmlRoot`). The redirect is the search pane an
// unknown id lands on, which shows the first result of a category search.
const SEARCH =
  'https://www.jobat.be/en/jobs/results/frontend/ict?orderbyclause=-jobpublishdate&online=7d';
const POSTING = 'https://www.jobat.be/en/jobs/data-engineer-i-databricks/job_32921392';

describe('the jobat.be registry entry', () => {
  it('takes the search and the postings in all three languages', () => {
    for (const url of [
      SEARCH,
      POSTING,
      'https://www.jobat.be/nl/jobs/data-engineer-i-databricks/job_32921392',
      'https://www.jobat.be/fr/emplois/data-engineer-i-databricks/job_32921392',
      'https://jobat.be/en/jobs/x/job_12345678',
    ]) {
      expect(getHandler(url), url).toBe(jobatHandler);
    }
  });

  it('leaves other sites naming it to the generic handler', () => {
    for (const url of [
      'https://example.com/redirect?to=https://www.jobat.be/en/jobs/x/job_12345678',
      'https://www.notjobat.be/en/jobs/x/job_12345678',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('jobatHandler.parseListPageLinks', () => {
  const parse = (html: string) => jobatHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 50 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('jobat-list.html'));
    expect(links).toHaveLength(50);
    expect(links[0]).toBe('https://www.jobat.be/en/jobs/back-end-developper/job_94214751');
    expect(links.at(-1)).toBe('https://www.jobat.be/en/jobs/collaborateur-it/job_40455967');
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/www\.jobat\.be\/en\/jobs\/[^/?]+\/job_\d+$/);
    }
  });

  it('lists one posting once, whichever language path and tracking it carries', () => {
    const html = [
      '/en/jobs/front-end-developer/job_12345678',
      'https://www.jobat.be/nl/jobs/front-end-developer/job_12345678?internal_source=job_jobatrecommender',
      '/fr/emplois/front-end-developer/job_12345678',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual(['https://www.jobat.be/en/jobs/front-end-developer/job_12345678']);
  });

  it('skips company pages, title and category searches, and other hosts', () => {
    const html = [
      '/en/jobs/companies/cobalt-heron/12345678',
      '/en/jobs/titles/web-developer',
      '/en/jobs/results/frontend/ict',
      '/en/jobs/ict/development',
      'https://www.example.com/en/jobs/front-end-developer/job_12345678',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('jobatHandler.parseDetailPage', () => {
  it("reads the posting's title, employer, date and sections", () => {
    const parsed = jobatHandler.parseDetailPage!(fixture('jobat-detail.html'), POSTING);
    expect(parsed.title).toBe('Data Engineer I Databricks');
    expect(parsed.company).toBe('Slate Grove');
    expect(parsed.date).toBe('2026-10-22');
    expect(parsed.description).toContain('Je ontwikkelt en onderhoudt data pipelines');
    expect(parsed.description).toContain('Minimaal 4 jaar ervaring');
    expect(parsed.description).toContain('Possibility to work from home: 2 days');
  });

  it('keeps the "others also viewed" carousel out of the employer and the description', () => {
    const parsed = jobatHandler.parseDetailPage!(fixture('jobat-detail-carousel.html'));
    expect(parsed.title).toBe('AI Engineer');
    expect(parsed.company).toBe('COBALT BADGER');
    expect(parsed.date).toBe('2026-10-21');
    expect(parsed.description).toContain('Als LLM en Agentic AI Engineer');
    expect(parsed.description).not.toContain('Russet Beacon');
    expect(parsed.description).not.toContain('Others also viewed');
  });
});

describe('jobatHandler.parseLocation', () => {
  it('reads the place, its district and the country, naming a city once', () => {
    expect(jobatHandler.parseLocation!(fixture('jobat-detail.html'))).toBe('Gent, Ghent, BE');
    expect(jobatHandler.parseLocation!(fixture('jobat-detail-carousel.html'))).toBe('Mechelen, BE');
  });
});

describe('jobat work types', () => {
  // The "Remote work" benefit sat on 8 of 8 postings read with it, every one hybrid or in office.
  it('reports none, the "Remote work" benefit included', () => {
    const html = fixture('jobat-detail.html');
    const site = { key: 'jobat', name: 'jobat', url: SEARCH, enabled: true };
    const meta = { title: '', date: '', resolvedUrl: POSTING, html };
    const facts = factsFromPage(site, POSTING, 'Data Engineer. '.repeat(40), meta);
    expect(html).toContain('Remote work');
    expect(facts.handler).toBe('jobat');
    expect(facts.workTypes).toBeUndefined();
  });
});

describe('jobatHandler.shouldSkipDetail', () => {
  it('keeps a posting', () => {
    expect(jobatHandler.shouldSkipDetail!(fixture('jobat-detail.html'))).toBeNull();
    expect(jobatHandler.shouldSkipDetail!(fixture('jobat-detail-carousel.html'))).toBeNull();
  });

  it('reads the search an unknown id redirects to as closed', () => {
    expect(jobatHandler.shouldSkipDetail!(fixture('jobat-detail-redirect.html'))).toBe('closed');
  });
});
