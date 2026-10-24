import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { builtinHandler } from '#src/handlers/builtin.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const locFixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/locations', name), 'utf8');

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('@postingwatch/core/config', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const handlerMod = await import('#src/handlers/builtin.js');
  const locMod = await import('@postingwatch/core/location/location');
  return {
    handler: handlerMod.builtinHandler,
    locationExcluded: (loc: string | null) => locMod.placeExclusion(loc) === 'excluded',
  };
}

describe('builtinHandler.shouldSkipDetail', () => {
  it('skips jobs with aria-label="Not Eligible" button', () => {
    const html = fixture('builtin-detail-not-eligible.html');
    expect(builtinHandler.shouldSkipDetail!(html)).toBe('not eligible');
  });

  it('keeps jobs with a normal Apply button', () => {
    const html = fixture('builtin-detail-eligible.html');
    expect(builtinHandler.shouldSkipDetail!(html)).toBeNull();
  });

  it('keeps jobs when html is empty', () => {
    expect(builtinHandler.shouldSkipDetail!('')).toBeNull();
  });

  it('does not false-positive on description text mentioning eligibility', () => {
    const html = `
      <html><body>
        <button aria-label="Apply Now">Apply Now</button>
        <p>Applicants must be eligible to work in the US.</p>
        <p>Not eligible for visa sponsorship.</p>
      </body></html>
    `;
    expect(builtinHandler.shouldSkipDetail!(html)).toBeNull();
  });
});

// The rows as Built In renders them (2026-10-03 captures): the posting's header row first,
// then one per similar-jobs card.
describe('builtinHandler.parseWorkTypes (the label beside the house icon)', () => {
  const row = (label: string) =>
    '<div class="d-flex align-items-start gap-sm">' +
    '<div class="d-flex justify-content-center align-items-center h-lg min-w-md">' +
    '<i class="fa-regular fa-house-building fs-xs text-pretty-blue" aria-hidden="true"></i></div>' +
    `<span class="font-barlow text-gray-03">${label}</span></div>`;

  it.each([
    ['Remote', ['remote']],
    ['Remote or Hybrid', ['remote', 'hybrid']],
    ['In-Office or Remote', ['on-site', 'remote']],
    ['Hybrid', ['hybrid']],
    ['In-Office', ['on-site']],
  ])('reads %s', (label, workTypes) => {
    expect(builtinHandler.parseWorkTypes!(row(label))).toEqual(workTypes);
  });

  it("reads the posting's own row, not a similar job's below it", () => {
    const html = row('In-Office or Remote') + row('Remote');
    expect(builtinHandler.parseWorkTypes!(html)).toEqual(['on-site', 'remote']);
  });

  it('reads the saved page, and nothing without the row', () => {
    expect(builtinHandler.parseWorkTypes!(fixture('builtin-detail.html'))).toEqual(['remote']);
    expect(builtinHandler.parseWorkTypes!('<h1>Frontend Engineer</h1>')).toEqual([]);
  });
});

describe('builtinHandler.parseLocation', () => {
  it('reads the "Hiring Remotely in <city>" block', () => {
    expect(builtinHandler.parseLocation!(locFixture('builtin-detail-1.html'))).toBe(
      'Hiring Remotely in Prague, CZE',
    );
    expect(builtinHandler.parseLocation!(locFixture('builtin-detail-2.html'))).toBe(
      'Hiring Remotely in New York, NY, USA',
    );
  });

  it('reads the places behind an "N Locations" label, one per line of its tooltip', () => {
    expect(builtinHandler.parseLocation!(locFixture('builtin-detail-3.html'))).toBe(
      'Toronto, ON, CAN; Seattle, WA, USA; New York, NY, USA; San Francisco, CA, USA',
    );
  });

  it('returns null when only HQ rows are present', () => {
    const html = `<div><div><div><i class="fa-location-dot"></i></div>HQ: Boston, MA</div></div>`;
    expect(builtinHandler.parseLocation!(html)).toBeNull();
  });
});

describe('builtinHandler location filtering', () => {
  it('excludes a Prague-hiring entry when EXCLUDED_LOCATIONS=prague', async () => {
    const { handler, locationExcluded } = await withExcluded(['prague']);
    const loc = handler.parseLocation!(locFixture('builtin-detail-1.html'));
    expect(locationExcluded(loc)).toBe(true);
  });

  it('keeps a NYC entry when excluding india', async () => {
    const { handler, locationExcluded } = await withExcluded(['india']);
    const loc = handler.parseLocation!(locFixture('builtin-detail-2.html'));
    expect(locationExcluded(loc)).toBe(false);
  });
});

describe('builtinHandler.parseDetailPage', () => {
  // Carrying it put this posting 19 bits from its startup.jobs twin, past the
  // simhash threshold of 10, so both were reported.
  it('leaves the Built In summary out of the description', () => {
    const { description } = builtinHandler.parseDetailPage!(fixture('builtin-detail.html'), 'x');
    expect(description!.length).toBeGreaterThan(200);
    expect(description).not.toContain('Summary Generated by Built In');
    expect(description).not.toContain('next-generation transportation dispatch platform');
    expect(description).toContain('Build Next-Gen Transportation Logistics Tech');
  });

  it('strips the summary when it shares a container with the posting', () => {
    const html = `
      <html><body><div class="job-description">
        <div>An LLM précis of the role, paraphrased in different words entirely.</div>
        <div>Summary Generated by Built In</div>
        <div>${'The employer text that the other board also carries. '.repeat(6)}</div>
      </div></body></html>`;
    const { description } = builtinHandler.parseDetailPage!(html, 'x');
    expect(description).not.toContain('paraphrased in different words');
    expect(description!.startsWith('The employer text')).toBe(true);
  });
});
