import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { pageParseOf } from '#src/handler-health.js';
import { indeedHandler } from '#src/handlers/indeed.js';
import { factsFromPage } from '#src/scraper.js';

const parse = (html: string) => indeedHandler.parseListPageLinks!(html);

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');
const locFixture = (name: string) => fixture(path.join('locations', name));

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('@postingwatch/core/config', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const handlerMod = await import('#src/handlers/indeed.js');
  const locMod = await import('@postingwatch/core/location/location');
  return {
    handler: handlerMod.indeedHandler,
    locationExcluded: (loc: string | null) => locMod.placeExclusion(loc) === 'excluded',
  };
}

describe('indeedHandler.parseListPageLinks', () => {
  it('rewrites /rc/clk?jk= tracker links to canonical /viewjob?jk= URL', () => {
    const html = `<a href="/rc/clk?jk=abc123def456&fccid=xyz">Job 1</a>`;
    const links = parse(html);
    expect(links).toHaveLength(1);
    expect(links[0]).toBe('https://www.indeed.com/viewjob?jk=abc123def456');
  });

  it('keeps direct /viewjob?jk= links unchanged', () => {
    const html = `<a href="/viewjob?jk=ff00aa11bb22cc33">Job 2</a>`;
    const links = parse(html);
    expect(links).toHaveLength(1);
    expect(links[0]).toBe('https://www.indeed.com/viewjob?jk=ff00aa11bb22cc33');
  });

  it('deduplicates by jk value across different click-tracker variants', () => {
    const html = `
      <a href="/rc/clk?jk=abc123def456&fccid=foo">Job</a>
      <a href="/rc/clk?jk=abc123def456&fccid=bar">Job (dup)</a>
      <a href="/viewjob?jk=ff00aa11bb22cc33">Other Job</a>
    `;
    const links = parse(html);
    expect(links).toHaveLength(2);
    expect(links[0]).toBe('https://www.indeed.com/viewjob?jk=abc123def456');
    expect(links[1]).toBe('https://www.indeed.com/viewjob?jk=ff00aa11bb22cc33');
  });

  it('ignores links without a jk param', () => {
    const html = `
      <a href="/account/login">Sign in</a>
      <a href="/companies">Companies</a>
      <a href="https://careers.external.com/jobs/123">External</a>
    `;
    expect(parse(html)).toHaveLength(0);
  });

  it('ignores jk values shorter than 8 characters', () => {
    const html = `<a href="/viewjob?jk=short">Bad</a>`;
    expect(parse(html)).toHaveLength(0);
  });

  it('ignores non-indeed hostnames even if they have jk params', () => {
    const html = `<a href="https://other.com/viewjob?jk=abc123def456">External</a>`;
    expect(parse(html)).toHaveLength(0);
  });

  it('keeps the origin of the page the links were listed on', () => {
    const html = `<a href="/rc/clk?jk=abc123def456">Job</a>`;
    const links = indeedHandler.parseListPageLinks!(html, 'http://indeed.com.localhost:4000/jobs');
    expect(links).toEqual(['http://indeed.com.localhost:4000/viewjob?jk=abc123def456']);
  });
});

// Saved 2026-09-23, React Native Web markup: hashed classes and no
// #jobDescriptionText, which matched nothing on this layout from 2026-09-20.
describe('indeedHandler.parseDetailPage, current layout', () => {
  const html = fixture('indeed-detail.html');
  const p = (page: string) => indeedHandler.parseDetailPage!(page);

  it('reads title, company, date and the whole description', () => {
    const parsed = p(html);
    expect(parsed.title).toBe('Senior GTM & Performance Analyst');
    expect(parsed.company).toBe('Aspen Raven');
    expect(parsed.date).toMatch(/^2026-09-22/);
    expect(markdownToText(parsed.description!)).toMatch(/^About Aspen Raven/);
    expect(parsed.description!.length).toBeGreaterThan(5000);
  });

  it('keeps the description when the rendered block is renamed again', () => {
    const renamed = html.replaceAll('simple-job-description-html', 'css-9x8y7z');
    expect(markdownToText(p(renamed).description!)).toMatch(/^About Aspen Raven/);
  });

  // Same text from either source, so reading JSON-LD first moved no fingerprint.
  it('reads the rendered block, word for word, on a page without JSON-LD', () => {
    const withoutJsonLd = html.replace(/<script type="application\/ld\+json">.*?<\/script>/s, '');
    expect(withoutJsonLd).not.toContain('application/ld+json');
    expect(markdownToText(p(withoutJsonLd).description!)).toMatch(/^About Aspen Raven/);
    expect(p(withoutJsonLd).description).toBe(p(html).description);
  });
});

// Saved 2026-10-30: the viewjob page Indeed switched to that day, with no JSON-LD.
// The header row is the company, the location and an optional work-setting chip.
describe('indeedHandler, the header-only layout of 2026-10-30', () => {
  const pages = {
    hybrid: fixture('indeed-detail-hybrid.html'),
    remote: fixture('indeed-detail-remote.html'),
    onsite: fixture('indeed-detail-onsite.html'),
  };

  it('carries no JSON-LD', () => {
    for (const page of Object.values(pages)) expect(page).not.toContain('application/ld+json');
  });

  it('reads the title without the tab suffix, and the company with or without its link', () => {
    expect(indeedHandler.parseDetailPage!(pages.hybrid)).toMatchObject({
      title: 'Senior Frontend React Engineer',
      company: 'Cobalt Grove',
    });
    expect(indeedHandler.parseDetailPage!(pages.remote)).toMatchObject({
      title: 'Front End Engineer',
      company: 'Umber Harbor',
    });
    expect(indeedHandler.parseDetailPage!(pages.onsite).company).toBe('Jade Pebble');
  });

  it('keeps the description', () => {
    const description = indeedHandler.parseDetailPage!(pages.hybrid).description!;
    expect(markdownToText(description)).toMatch(/building the future of legal services/);
  });

  it('reads the location with the country of the Indeed site', () => {
    expect(indeedHandler.parseLocation!(pages.hybrid)).toBe('Austin, TX, United States');
    expect(indeedHandler.parseLocation!(pages.remote)).toBe('Remote, United States');
  });

  it('reads the work type off the chip after the location, not off a "Remote" location', () => {
    expect(indeedHandler.parseWorkTypes!(pages.hybrid)).toEqual(['hybrid']);
    expect(indeedHandler.parseWorkTypes!(pages.remote)).toEqual(['remote']);
    expect(indeedHandler.parseWorkTypes!(pages.onsite)).toEqual([]);
  });

  // The page prints no date at all, so a missing one says nothing about its markup.
  it('leaves site health no field to miss on a hybrid posting', () => {
    const url = 'https://www.indeed.com/viewjob?jk=00000000000000aa';
    const site = { key: 'indeed', name: 'www.indeed.com', url, enabled: true };
    const meta = { title: '', date: '', resolvedUrl: url, html: pages.hybrid };
    const facts = factsFromPage(site, url, 'Frontend engineer. '.repeat(60), meta, indeedHandler);
    expect(pageParseOf(indeedHandler, facts)?.missed).toEqual([]);
  });
});

describe('indeedHandler.parseLocation', () => {
  const p = (html: string) => indeedHandler.parseLocation!(html);

  it('reads the first data-testid="*location*" element', () => {
    expect(p(locFixture('indeed-detail-1.html'))).toBe('San Francisco, CA');
  });

  it('reads the JSON-LD address on the current layout, which labels no location', () => {
    expect(p(fixture('indeed-detail.html'))).toBe('Atlanta, GA, US');
  });

  it('returns null when bot-walled (no job content)', () => {
    expect(p(locFixture('indeed-detail-2.html'))).toBeNull();
  });
});

describe('indeedHandler location filtering', () => {
  it('excludes "San Francisco, CA" when EXCLUDED_LOCATIONS=san francisco', async () => {
    const { handler, locationExcluded } = await withExcluded(['san francisco']);
    const loc = handler.parseLocation!(locFixture('indeed-detail-1.html'));
    expect(locationExcluded(loc)).toBe(true);
  });

  it('keeps the entry when parseLocation returns null (unknown → keep)', async () => {
    const { handler, locationExcluded } = await withExcluded(['india']);
    const loc = handler.parseLocation!(locFixture('indeed-detail-2.html'));
    expect(locationExcluded(loc)).toBe(false);
  });
});

// Every class is hashed, so the badge is matched on its whole text. Indeed marks
// fully remote postings TELECOMMUTE and leaves hybrid ones unmarked.
describe('indeedHandler.parseWorkTypes', () => {
  const page = (badges: string[], jobLocationType?: string) =>
    `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Business Analyst',
      ...(jobLocationType ? { jobLocationType } : {}),
    })}</script>` + badges.map((b) => `<div dir="ltr" class="css-1x">${b}</div>`).join('');

  it('reads the "Hybrid work" badge', () => {
    expect(indeedHandler.parseWorkTypes!(page(['Remote', 'Hybrid work']))).toEqual(['hybrid']);
  });

  it('takes remote from the JSON-LD, not from a "Remote" location line', () => {
    expect(indeedHandler.parseWorkTypes!(page(['Remote'], 'TELECOMMUTE'))).toEqual(['remote']);
    expect(indeedHandler.parseWorkTypes!(page(['Remote']))).toEqual([]);
  });
});
