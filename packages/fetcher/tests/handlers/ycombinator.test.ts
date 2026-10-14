import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ycombinatorHandler } from '#src/handlers/ycombinator.js';
import { getHandler } from '#src/handlers/index.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');
const locFixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/locations', name), 'utf8');

const parse = (html: string) => ycombinatorHandler.parseListPageLinks!(html);

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('@postingwatch/core/config', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const handlerMod = await import('#src/handlers/ycombinator.js');
  const locMod = await import('@postingwatch/core/location/location');
  return {
    handler: handlerMod.ycombinatorHandler,
    locationExcluded: (loc: string | null) => locMod.placeExclusion(loc) === 'excluded',
  };
}

describe('ycombinatorHandler.parseListPageLinks', () => {
  it('extracts exact URLs from live fixture', () => {
    const links = parse(fixture('ycombinator-list.html'));

    expect(links).toContain(
      'https://www.ycombinator.com/companies/basalt-beacon/jobs/qWvLdJq-product-engineer-basalt-beacon-platform',
    );
    expect(links).toContain(
      'https://www.ycombinator.com/companies/basalt-atlas/jobs/ujzRP1t-software-engineer-data-platform',
    );
    expect(links).toContain(
      'https://www.ycombinator.com/companies/saffron-comet/jobs/GKls2H5-fullstack-engineer',
    );
  });

  it('all returned URLs follow /companies/<slug>/jobs/<slug> pattern', () => {
    const links = parse(fixture('ycombinator-list.html'));
    expect(links.length).toBeGreaterThan(0);
    for (const url of links) {
      expect(url).toMatch(/^https:\/\/www\.ycombinator\.com\/companies\/[^/]+\/jobs\/[^/]+$/);
    }
  });

  it('deduplicates repeated links', () => {
    const html = `
      <a href="/companies/acme/jobs/abc123-senior-engineer">Job</a>
      <a href="/companies/acme/jobs/abc123-senior-engineer">Job (dup)</a>
      <a href="/companies/beta/jobs/xyz789-frontend-dev">Other Job</a>
    `;
    const links = parse(html);
    expect(links).toHaveLength(2);
    expect(links[0]).toBe('https://www.ycombinator.com/companies/acme/jobs/abc123-senior-engineer');
    expect(links[1]).toBe('https://www.ycombinator.com/companies/beta/jobs/xyz789-frontend-dev');
  });

  it('ignores company pages and nav links', () => {
    const html = `
      <a href="/companies/acme">Acme</a>
      <a href="/companies">Browse companies</a>
      <a href="/jobs">Jobs</a>
      <a href="https://www.workatastartup.com/jobs">External</a>
    `;
    expect(parse(html)).toHaveLength(0);
  });
});

describe('ycombinatorHandler.parseLocation', () => {
  const p = (html: string) => ycombinatorHandler.parseLocation!(html);

  it('reads the last non-bullet span after h1.ycdc-section-title', () => {
    expect(p(locFixture('ycombinator-detail-1.html'))).toBe('New York, NY');
    expect(p(locFixture('ycombinator-detail-2.html'))).toBe('San Francisco, CA, US / Remote (CA)');
    expect(p(locFixture('ycombinator-detail-3.html'))).toBe('London, UK / PT / Remote');
  });

  it('returns null when no ycdc title row is present', () => {
    expect(p('<html><body><h1>Title</h1></body></html>')).toBeNull();
  });
});

describe('ycombinatorHandler location filtering', () => {
  // "London, UK / PT / Remote": a posting that also hires in Portugal, or remote.
  it('keeps a posting London is only one place of when EXCLUDED_LOCATIONS=london', async () => {
    const { handler, locationExcluded } = await withExcluded(['london']);
    const loc = handler.parseLocation!(locFixture('ycombinator-detail-3.html'));
    expect(locationExcluded(loc)).toBe(false);
    expect(locationExcluded('London, UK')).toBe(true);
  });

  it('keeps the NY entry when excluding india', async () => {
    const { handler, locationExcluded } = await withExcluded(['india']);
    const loc = handler.parseLocation!(locFixture('ycombinator-detail-1.html'));
    expect(locationExcluded(loc)).toBe(false);
  });
});

// Same YC data as workatastartup, read under its rule.
describe('ycombinatorHandler.parseWorkTypes (from the location)', () => {
  const p = (html: string) => ycombinatorHandler.parseWorkTypes!(html);

  it('offers each place listed: an office, or remote where the entry says so', () => {
    // "San Francisco, CA, US / Remote (CA)" and "London, UK / PT / Remote"
    expect(p(locFixture('ycombinator-detail-2.html'))).toEqual(['on-site', 'remote']);
    expect(p(locFixture('ycombinator-detail-3.html'))).toEqual(['on-site', 'remote']);
    // "New York, NY"
    expect(p(locFixture('ycombinator-detail-1.html'))).toEqual(['on-site']);
  });

  it('is unknown without the title row', () => {
    expect(p('<html><body><h1>Title</h1></body></html>')).toEqual([]);
  });
});

describe('YC postings reach the YC handler', () => {
  // 2026-10-03: the registry matched ycombinator.com/jobs only, so every posting
  // was parsed by the generic handler.
  it('routes /companies/<slug>/jobs/<id> as well as the listings', () => {
    expect(
      getHandler(
        'https://www.ycombinator.com/companies/artie/jobs/7KTFRRy-senior-software-engineer',
      ),
    ).toBe(ycombinatorHandler);
    expect(getHandler('https://www.ycombinator.com/jobs/role/software-engineer')).toBe(
      ycombinatorHandler,
    );
  });
});
