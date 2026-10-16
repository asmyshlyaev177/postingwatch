import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { ziprecruiterHandler } from '#src/handlers/ziprecruiter.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-16 from the search below, newest first; scrubbed, so names and ids are mocks.
const SEARCH =
  'https://www.ziprecruiter.ie/jobs/search?q=Frontend&l=New+Ross%2C+County+Wexford%2C+Ireland&lat=52.4&long=-6.94&d=&sort=published_at';

const jsonLdPage = (posting: Record<string, unknown>) =>
  `<script type="application/ld+json">${JSON.stringify({
    '@context': 'http://schema.org/',
    '@type': 'JobPosting',
    title: 'Senior Backend Engineer (Go)',
    datePosted: '2026-10-13',
    ...posting,
  })}</script>`;

describe('the ZipRecruiter Ireland registry entry', () => {
  it('takes the Irish board, its search and its postings', () => {
    expect(getHandler(SEARCH)).toBe(ziprecruiterHandler);
    expect(
      getHandler('https://www.ziprecruiter.ie/jobs/328803124-full-stack-engineer-at-cedar-bison'),
    ).toBe(ziprecruiterHandler);
  });

  // ziprecruiter.com is another app, with other markup; the Google sweep surfaces its category pages.
  it('leaves the US site to the generic handler', () => {
    expect(getHandler('https://www.ziprecruiter.com/Jobs/Frontend-Developer').name).toBe('generic');
  });
});

describe('ziprecruiterHandler.parseListPageLinks', () => {
  const parse = (html: string, pageUrl = SEARCH) =>
    ziprecruiterHandler.parseListPageLinks!(html, pageUrl);

  it("reads the page's 20 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('ziprecruiter-list.html'));
    expect(links).toHaveLength(20);
    expect(links[0]).toBe(
      'https://www.ziprecruiter.ie/jobs/821027235-senior-software-engineer-at-amber-anchor',
    );
    expect(links.at(-1)).toBe(
      'https://www.ziprecruiter.ie/jobs/676201584-fullstack-engineer-investigator-tools-at-technical-recruiter-contract-jade-lantern',
    );
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/www\.ziprecruiter\.ie\/jobs\/\d+-[a-z0-9-]+$/);
    }
  });

  it('drops the query and the fragment, and lists a posting once', () => {
    const html =
      '<a href="/jobs/123456789-ui-engineer-at-cedar-bison?utm_source=alert#apply">a</a>' +
      '<a href="https://www.ziprecruiter.ie/jobs/123456789-ui-engineer-at-cedar-bison">b</a>';
    expect(parse(html)).toEqual([
      'https://www.ziprecruiter.ie/jobs/123456789-ui-engineer-at-cedar-bison',
    ]);
  });

  it('takes a bare id, which serves the posting too', () => {
    expect(parse('<a href="/jobs/123456789">a</a>')).toEqual([
      'https://www.ziprecruiter.ie/jobs/123456789',
    ]);
  });

  it('skips the search, its pages, the feed and the account links', () => {
    const html = [
      '/jobs/search?q=Frontend&page=2',
      '/jobs/search',
      '/jobs.rss',
      '/employers/sign_in',
      '/profiles/sign_up',
      '/jobs/123456789-ui-engineer/apply',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });

  it('keeps only postings on the host the list was read from', () => {
    const html =
      '<a href="https://www.ziprecruiter.com/jobs/123456789-ui-engineer">us</a>' +
      '<a href="/jobs/987654321-ui-engineer">here</a>';
    expect(parse(html, 'http://ziprecruiter.ie.localhost:4000/jobs/search?q=ui')).toEqual([
      'http://ziprecruiter.ie.localhost:4000/jobs/987654321-ui-engineer',
    ]);
  });
});

describe('ziprecruiterHandler.parseDetailPage', () => {
  const html = fixture('ziprecruiter-detail.html');
  const parse = (page: string) => ziprecruiterHandler.parseDetailPage!(page);

  it('reads title, company and date off the JSON-LD, and the whole description', () => {
    const parsed = parse(html);
    expect(parsed.title).toBe('Front End Developer');
    expect(parsed.company).toBe('Cedar Bison');
    expect(parsed.date).toBe('2026-10-14');
    const text = markdownToText(parsed.description!);
    expect(text).toMatch(/^Job Description:\s+Cedar Bison Brokerage is seeking a Front End/);
    expect(text).toMatch(
      /Support predictable and sustainable delivery outcomes\.\s+Category:\s+Information Technology$/,
    );
  });

  // The page lists other postings beside this one: Latest Jobs, More from <company>, Similar Jobs.
  it("leaves the sidebars' postings out of the description", () => {
    const description = parse(html).description!;
    expect(html).toContain('Similar Jobs');
    expect(description).not.toContain('Similar Jobs');
    expect(description).not.toContain('Lichen Meadow');
  });

  it('reads the rendered block, word for word, on a page without JSON-LD', () => {
    const withoutJsonLd = html.replace(
      /<script type="application\/ld\+json">[\s\S]*?<\/script>/,
      '',
    );
    expect(withoutJsonLd).not.toContain('application/ld+json');
    expect(parse(withoutJsonLd).description).toBe(parse(html).description);
  });

  it('reads the rendered block when the JSON-LD description is empty', () => {
    const body =
      'You will build the booking flow in React and TypeScript, and own its accessibility audits.';
    const page = `${jsonLdPage({ description: '' })}<div class="job-body"><p>${body}</p></div>`;
    expect(parse(page).description).toBe(body);
  });
});

describe('ziprecruiterHandler company', () => {
  const companyOf = (name: string) =>
    ziprecruiterHandler.parseDetailPage!(
      jsonLdPage({ hiringOrganization: { '@type': 'Organization', name } }),
    ).company;

  it('takes the employer after the last " @ ", where a feed filed a job title', () => {
    expect(companyOf('Senior Frontend Engineer (React) @ Granite Grove')).toBe('Granite Grove');
    expect(companyOf('Engineer @ Home Office @ Granite Grove')).toBe('Granite Grove');
    expect(
      companyOf(
        'Senior Enterprise Solutions/Value Engineer (Process Intelligence & Task Mining) @ Hazel Harbor',
      ),
    ).toBe('Hazel Harbor');
    expect(companyOf('Trading Desk Lead, Kraken Prime @ Jade Lantern')).toBe('Jade Lantern');
  });

  it('leaves a name without a spaced " @ " as it is', () => {
    expect(companyOf('Cedar Bison')).toBe('Cedar Bison');
    expect(companyOf('Tech@Aspen Atlas')).toBe('Tech@Aspen Atlas');
  });

  it('reads no employer when nothing follows the last " @ "', () => {
    expect(companyOf('Frontend Engineer @ ')).toBeUndefined();
    expect(companyOf(' @ ')).toBeUndefined();
  });
});

describe('ziprecruiterHandler.parseLocation', () => {
  const parse = (page: string) => ziprecruiterHandler.parseLocation!(page);
  const placed = (address: Record<string, string>) =>
    jsonLdPage({
      jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', ...address } },
    });

  it('reads the JSON-LD address', () => {
    expect(parse(fixture('ziprecruiter-detail.html'))).toBe('Galway, Connacht, Ireland');
  });

  // The card reads "Waterford,Muns,IE,X91 V62N" for the same posting.
  it('leaves the postcode out', () => {
    const html = placed({
      addressLocality: 'Waterford',
      addressRegion: 'Munster',
      postalCode: 'X91',
      addressCountry: 'Ireland',
    });
    expect(parse(html)).toBe('Waterford, Munster, Ireland');
  });

  it('reads a posting placed in the country alone', () => {
    const html = placed({
      addressLocality: '',
      addressRegion: '',
      postalCode: '',
      addressCountry: 'Ireland',
    });
    expect(parse(html)).toBe('Ireland');
  });
});

describe('ziprecruiterHandler work type', () => {
  // The Workplace facet files every posting under On Site, "(Remote)" titles among them.
  it('reads none', () => {
    expect(ziprecruiterHandler.parseWorkTypes).toBeUndefined();
  });
});
