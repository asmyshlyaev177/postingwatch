import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { startupHandler } from '#src/handlers/startup.js';

const locFixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/locations', name), 'utf8');

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('@jobbot/core/config', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const handlerMod = await import('#src/handlers/startup.js');
  const locMod = await import('@jobbot/core/location/location');
  return { handler: handlerMod.startupHandler, locationExcluded: locMod.locationExcluded };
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
