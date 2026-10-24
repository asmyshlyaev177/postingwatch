import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { monsterHandler } from '#src/handlers/monster.js';
import { DETAIL_SOURCE } from '#src/handlers/types.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Both pages are Common Crawl's copies (Sep-Oct 2026), since monster.com refuses this machine;
// scripts are stripped as the fetcher's extractor strips them, and the scrub left mock names and ids.
const LIST = 'https://www.monster.com/jobs/q-application-developer-jobs-l-tysons-va';
const POSTING =
  'https://www.monster.com/job-openings/cloud-software-engineer-ts-sci-with-poly-required-hybrid-remote-columbia-md--8950c77f-434a-4b02-a91e-c47b24a37fb6';

const jsonLdPage = (posting: Record<string, unknown>, body = '') =>
  `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: 'Senior Frontend Engineer',
    datePosted: '2026-10-20T00:00:00',
    hiringOrganization: { '@type': 'Organization', name: 'Cedar Bison' },
    ...posting,
  })}</script>${body}`;

describe('the Monster registry entry', () => {
  it('takes the US board, its searches and its postings', () => {
    expect(getHandler(LIST)).toBe(monsterHandler);
    expect(getHandler('https://www.monster.com/jobs/search?q=Frontend&where=Remote')).toBe(
      monsterHandler,
    );
    expect(getHandler(POSTING)).toBe(monsterHandler);
  });

  it("leaves the other countries' Monsters, which were not checked, to the generic handler", () => {
    expect(getHandler('https://www.monster.co.uk/jobs/search?q=Frontend').name).toBe('generic');
    expect(getHandler('https://www.monster.de/jobs/suche?q=Frontend').name).toBe('generic');
    expect(getHandler('https://www.monster.com.sg/jobs/search?q=Frontend').name).toBe('generic');
  });

  // The WAF answers a plain request with a 403 before any page is served.
  it('reads postings in a browser tab', () => {
    expect(monsterHandler.detailSource?.kind ?? DETAIL_SOURCE.browser).toBe(DETAIL_SOURCE.browser);
  });
});

describe('monsterHandler.parseListPageLinks', () => {
  const parse = (html: string, pageUrl = LIST) => monsterHandler.parseListPageLinks!(html, pageUrl);

  it("reads the page's 20 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('monster-list.html'));
    expect(links).toHaveLength(20);
    expect(links[0]).toBe(
      'https://www.monster.com/job-openings/senior-net-application-developer-secret-clearance-reston-va--d3b63dfe-b867-4cf1-816f-50c04eb22401',
    );
    expect(links.at(-1)).toBe(
      'https://www.monster.com/job-openings/senior-angular-developer-washington-dc--09299d0d-ee72-4246-9c9f-96db1fdf72e3',
    );
    for (const link of links) {
      expect(link).toMatch(
        /^https:\/\/www\.monster\.com\/job-openings\/[a-z0-9-]+--[0-9a-f-]{36}$/,
      );
    }
  });

  it('resolves the protocol-relative card links, drops query and fragment, lists a posting once', () => {
    const id = '1b0234a2-8bff-439e-aa80-f18a90f56e87';
    const html =
      `<a href="//www.monster.com/job-openings/ui-engineer-reston-va--${id}?sid=1#apply">a</a>` +
      `<a href="https://www.monster.com/job-openings/ui-engineer-reston-va--${id}">b</a>`;
    expect(parse(html)).toEqual([
      `https://www.monster.com/job-openings/ui-engineer-reston-va--${id}`,
    ]);
  });

  it('skips the result pages, the browse links and the account links', () => {
    const html = [
      '/jobs/q-application-developer-jobs-l-tysons-va?page=2',
      '/jobs/l-tysons-va',
      '/jobs/q-remote-it-jobs',
      '/profile/valid-profile-continue?redirectUri=/&mode=Login',
      'https://hiring.monster.com/?intcid=skr_www_TopNav_Employer',
      '/job-openings/no-id-here',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });

  it('keeps only postings on the host the list was read from', () => {
    const id = '2a321b4b-c7c1-4413-951a-f099ed7e6c33';
    const html =
      `<a href="https://www.monster.co.uk/job-openings/ui-engineer-london--${id}">uk</a>` +
      `<a href="/job-openings/ui-engineer-reston-va--${id}">here</a>`;
    expect(parse(html, 'http://www.monster.com.localhost:4000/jobs/search?q=ui')).toEqual([
      `http://www.monster.com.localhost:4000/job-openings/ui-engineer-reston-va--${id}`,
    ]);
  });
});

describe('monsterHandler.parseDetailPage', () => {
  const html = fixture('monster-detail.html');
  const parse = (page: string) => monsterHandler.parseDetailPage!(page);

  it('reads title, company and date off the JSON-LD', () => {
    const parsed = parse(html);
    expect(parsed.title).toBe('Cloud Software Engineer (TS/SCI with Poly required, Hybrid Remote)');
    expect(parsed.company).toBe('Hazel Atlas');
    expect(parsed.date).toBe('2026-07-03T00:00:00');
  });

  it("reads the employer's whole text, without the clamp's toggle", () => {
    const text = markdownToText(parse(html).description!);
    expect(text).toMatch(/^Description\s+A little about us:\s+At Hazel Atlas, we are pioneers/);
    expect(text).toMatch(/Join us as we bring digital transformation to the fight!$/);
    expect(text).not.toContain('Show more');
  });

  // The JSON-LD copy ends in Monster's own skill tags and an "undefined: <company>" line.
  it("leaves out the skill list Monster appends to the JSON-LD's copy", () => {
    const description = parse(html).description!;
    expect(html).toContain('<b>undefined:</b>');
    expect(description).not.toContain('undefined');
    expect(description).not.toContain('Sales Closing Skills');
  });

  it('reads the clamp wrapper by its test id, the later markup', () => {
    const body =
      'You will build the booking flow in React and TypeScript, and own its accessibility audits.';
    const page = jsonLdPage(
      { description: `<p>${body}</p><p><b>Skills:</b> React</p>` },
      `<div data-testid="svx-description-container-inner"><div data-testid="description-clamp-wrapper"><p>${body}</p></div><button>Show more</button></div>`,
    );
    expect(parse(page).description).toBe(body);
  });

  it('falls back to the JSON-LD copy on a page with no rendered description', () => {
    const body = 'You will build the booking flow in React and TypeScript, end to end.';
    expect(parse(jsonLdPage({ description: `<p>${body}</p>` })).description).toBe(body);
  });
});

describe('monsterHandler.parseLocation', () => {
  it('reads the JSON-LD address', () => {
    expect(monsterHandler.parseLocation!(fixture('monster-detail.html'))).toBe(
      'Columbia, Maryland, US',
    );
  });
});

describe('monsterHandler work type', () => {
  // The saved posting is titled "Hybrid Remote" and carries both the "Remote" flag and
  // JSON-LD TELECOMMUTE, as 5 of 6 hybrid-titled postings sampled did (2026-10-24).
  it('reads none, since the remote flag and TELECOMMUTE cover hybrid postings too', () => {
    const html = fixture('monster-detail.html');
    expect(html).toContain('"jobLocationType":"TELECOMMUTE"');
    expect(html).toContain('data-testid="jobDetailRemoteFlag"');
    expect(monsterHandler.parseWorkTypes).toBeUndefined();
  });
});
