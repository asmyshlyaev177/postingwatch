import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { startupHandler } from '#src/handlers/startup.js';

const locFixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/locations', name), 'utf8');

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('@postingwatch/core/config', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const handlerMod = await import('#src/handlers/startup.js');
  const locMod = await import('@postingwatch/core/location/location');
  return {
    handler: handlerMod.startupHandler,
    locationExcluded: (loc: string | null) => locMod.placeExclusion(loc) === 'excluded',
  };
}

describe('startupHandler.parseLocation', () => {
  const p = (html: string) => startupHandler.parseLocation!(html);

  it('joins /locations/ chips from the job header row', () => {
    expect(p(locFixture('startup-detail-1.html'))).toBe('Brazil');
    expect(p(locFixture('startup-detail-2.html'))).toBe('Nebraska, U.S.');
    expect(p(locFixture('startup-detail-3.html'))).toBe('Singapore');
  });

  it('returns null when the page lacks the header chip row', () => {
    expect(p('<html><body><h1>Title</h1></body></html>')).toBeNull();
  });
});

describe('startupHandler location filtering', () => {
  it('excludes a Brazil entry when EXCLUDED_LOCATIONS=brazil', async () => {
    const { handler, locationExcluded } = await withExcluded(['brazil']);
    const loc = handler.parseLocation!(locFixture('startup-detail-1.html'));
    expect(locationExcluded(loc)).toBe(true);
  });

  it('keeps a Brazil entry when excluding india', async () => {
    const { handler, locationExcluded } = await withExcluded(['india']);
    const loc = handler.parseLocation!(locFixture('startup-detail-1.html'));
    expect(locationExcluded(loc)).toBe(false);
  });
});

describe('startupHandler.parseDetailPage', () => {
  const describeFixture = (name: string) =>
    startupHandler.parseDetailPage!(locFixture(name), 'https://startup.jobs/role-1234').description;

  // The related-jobs frame under the posting moved simhash 14 bits from the
  // same job on builtin.com, past the threshold of 10, so both were reported.
  it('leaves the related-jobs frame out of the description', () => {
    for (const name of [
      'startup-detail-1.html',
      'startup-detail-2.html',
      'startup-detail-3.html',
    ]) {
      const description = describeFixture(name);
      expect(description!.length).toBeGreaterThan(200);
      expect(description).not.toContain('Similar jobs');
      expect(description).not.toContain('Job status');
    }
  });
});

describe('startupHandler.parseWorkTypes (the chip row under the title)', () => {
  const page = (chips: string[]) =>
    '<div class="flex gap-3 items-center"><div><a href="/company/larkspur">Larkspur Labs</a>' +
    '<h1 class="font-semibold text-4xl">Agentic AI Engineer</h1></div></div>' +
    '<div class="flex flex-wrap gap-x-6 gap-y-2 mt-3 pb-4 mb-4">' +
    '<div class="flex items-center gap-1.5"><span><a class="hover:underline" href="/locations/india">India</a></span></div>' +
    // The employment type links to /remote-full-time-jobs on remote postings.
    '<div class="flex items-center gap-1.5"><a class="hover:underline" href="/remote-full-time-jobs">Full-Time</a></div>' +
    chips
      .map(
        (c) =>
          `<div class="flex items-center gap-1.5"><a class="hover:underline" href="/">${c}</a></div>`,
      )
      .join('') +
    '</div>';

  it.each([
    ['Remote', 'remote'],
    ['Hybrid', 'hybrid'],
    ['On-site', 'on-site'],
  ])('reads the %s chip', (chip, workType) => {
    expect(startupHandler.parseWorkTypes!(page([chip]))).toEqual([workType]);
  });

  it('reads every arrangement chip the posting shows', () => {
    expect(startupHandler.parseWorkTypes!(page(['Remote', 'Hybrid']))).toEqual([
      'remote',
      'hybrid',
    ]);
  });

  it('is unknown without an arrangement chip, whatever the links point at', () => {
    expect(startupHandler.parseWorkTypes!(page([]))).toEqual([]);
  });

  // The related-jobs frame follows one level up and lists other postings' chips.
  it('reads only the header row, even one without a place chip', () => {
    const header =
      '<div class="flex gap-3 items-center"><div><a href="/company/ferngrove">Ferngrove Studio</a>' +
      '<h1 class="font-semibold text-4xl">Senior React Native Engineer</h1></div></div>' +
      '<div class="flex flex-wrap gap-x-6 gap-y-2 mt-3 pb-4">' +
      '<div class="flex items-center gap-1.5"><a href="/full-time-jobs">Full-Time</a></div>' +
      '<div class="flex items-center gap-1.5"><a href="/">On-site</a></div></div>';
    const related =
      '<turbo-frame id="related"><a href="/senior-react-native-engineer-quillmark">Senior React Native Engineer</a>' +
      '<a href="/locations/london">London</a><a href="/">Remote</a></turbo-frame>';
    const html = `<main><div>${header}</div>${related}</main>`;

    expect(startupHandler.parseWorkTypes!(html)).toEqual(['on-site']);
    expect(startupHandler.parseLocation!(html)).toBeNull();
  });
});
