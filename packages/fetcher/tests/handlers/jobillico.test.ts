import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { jobillicoHandler } from '#src/handlers/jobillico.js';
import { DETAIL_SOURCE } from '#src/handlers/types.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 and scrubbed, so employer names are mocks. The list is the search below without
// its scripts; the posting is what fetchPageHttp hands the parsers.
const SEARCH = 'https://www.jobillico.com/search-jobs?skwd=frontend&sort=date';
const POSTING =
  'https://www.jobillico.com/en/job-offer/birch-raven/senior-ai-software-developer-python-generative-ai-/90194436';

const jsonLdPage = (posting: Record<string, unknown>) =>
  `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: 'Front-end developer',
    datePosted: '2026-10-13',
    ...posting,
  })}</script>`;

describe('the Jobillico registry entry', () => {
  it('takes the search and the postings in either UI language', () => {
    expect(getHandler(SEARCH)).toBe(jobillicoHandler);
    expect(getHandler(POSTING)).toBe(jobillicoHandler);
    expect(
      getHandler('https://www.jobillico.com/fr/offre-d-emploi/birch-raven/developpeur-python/123'),
    ).toBe(jobillicoHandler);
  });
});

describe('jobillicoHandler.parseListPageLinks', () => {
  const parse = (html: string) => jobillicoHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 9 posting cards in listing order, and none of its other links", () => {
    const links = parse(fixture('jobillico-list.html'));
    expect(links).toHaveLength(9);
    expect(links[0]).toBe(
      'https://www.jobillico.com/en/job-offer/copper-quarrykXhiGw/engineer-full-stack-ai-sw/37892993',
    );
    expect(links.at(-1)).toBe(
      'https://www.jobillico.com/en/job-offer/coral-orchard/part-time-head-cashier-contract-/77948400',
    );
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/www\.jobillico\.com\/en\/job-offer\/[^/?]+\/[^/?]+\/\d+$/);
    }
  });

  it('drops the tracking query and lists a posting once', () => {
    const html =
      '<a href="/en/job-offer/birch-raven/front-end-developer/123456?lshs=ab12&upg=1&lijn=123456">a</a>' +
      '<a href="https://www.jobillico.com/en/job-offer/birch-raven/front-end-developer/123456">b</a>';
    expect(parse(html)).toEqual([
      'https://www.jobillico.com/en/job-offer/birch-raven/front-end-developer/123456',
    ]);
  });

  it('takes a French posting link as listed', () => {
    expect(
      parse('<a href="/fr/offre-d-emploi/birch-raven/developpeur-web/123456?upg=1">a</a>'),
    ).toEqual(['https://www.jobillico.com/fr/offre-d-emploi/birch-raven/developpeur-web/123456']);
  });

  // Partner cards open an external redirect from a "#" link; the Vue template's href is unrendered.
  it('skips partner cards, the template, employers, favourites, the pager and the preview route', () => {
    const html = [
      '#',
      "'/en/job-offer/' + job.sHandle + '/' + job.sTitleUrl + '/' + job.iNoJob",
      '/see-company/birch-raven?lshs=ab12',
      '/add-this-favorite-job/123456/L3NlYXJjaC1qb2Jz',
      '/search-jobs?skwd=frontend&sort=date&ipg=2',
      '/search-jobs/telecommuting',
      '/en/job-offer-vue/birch-raven/front-end-developer/123456',
      'https://example.com/en/job-offer/birch-raven/front-end-developer/123456',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('jobillicoHandler.parseDetailPage', () => {
  const html = fixture('jobillico-detail.html');
  const parse = (page: string) => jobillicoHandler.parseDetailPage!(page);
  const withoutJsonLd = html.replace(
    /<script type="application\/ld\+json">[\s\S]*?<\/script>/g,
    '',
  );

  it('reads company, date and the whole description off the JSON-LD', () => {
    const parsed = parse(html);
    expect(parsed.company).toBe('Birch Raven');
    expect(parsed.date).toBe('2026-09-29');
    const text = markdownToText(parsed.description!);
    expect(text).toMatch(
      /^We are recruiting a Senior AI Software Developer for a leading Canadian/,
    );
    expect(text).toMatch(/Only candidates selected for further consideration will be contacted\.$/);
  });

  // The JSON-LD reads "Senior ai software developer (python & generative ai)".
  it("reads the title as the employer wrote it, off the page's heading", () => {
    expect(parse(html).title).toBe('Senior AI Software Developer (Python & Generative AI)');
  });

  it('reads the JSON-LD title on a page without a heading', () => {
    expect(parse(jsonLdPage({})).title).toBe('Front-end developer');
  });

  // The sidebars list the employer's other offers and similar jobs from other employers.
  it("leaves the sidebars' postings out of the description", () => {
    const description = parse(html).description!;
    expect(html).toContain('More similar jobs like');
    expect(description).not.toContain('More similar jobs like');
    expect(description).not.toContain('Azure Cloud Engineer');
  });

  it('reads the rendered block, word for word, on a page without JSON-LD', () => {
    expect(withoutJsonLd).not.toContain('application/ld+json');
    expect(parse(withoutJsonLd).description).toBe(parse(html).description);
  });
});

describe('jobillicoHandler work type', () => {
  // The employer's "Telecommuting" tick sets TELECOMMUTE on hybrid postings too: this one asks for
  // three days a week in the office.
  it('reads none, though the posting is marked TELECOMMUTE', () => {
    const html = fixture('jobillico-detail.html');
    expect(html).toContain('"jobLocationType":"TELECOMMUTE"');
    expect(html).toContain('three days per week');
    expect(jobillicoHandler.parseWorkTypes).toBeUndefined();
  });
});

describe('jobillicoHandler.parseLocation', () => {
  it("reads the JSON-LD address, the employer's office", () => {
    expect(jobillicoHandler.parseLocation!(fixture('jobillico-detail.html'))).toBe(
      'Montreal, QC, CA',
    );
  });
});

describe('jobillicoHandler detail source', () => {
  it('reads postings over plain HTTPS', () => {
    expect(jobillicoHandler.detailSource).toEqual({ kind: DETAIL_SOURCE.http });
  });
});

describe('jobillicoHandler.shouldSkipDetail', () => {
  it('skips a page without a JobPosting, which a dead id lands on, and keeps a posting', () => {
    expect(jobillicoHandler.shouldSkipDetail!('<html><body><h1>404</h1></body></html>')).toBe(
      'closed',
    );
    expect(jobillicoHandler.shouldSkipDetail!(fixture('jobillico-detail.html'))).toBeNull();
  });
});
