import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fourDayWeekHandler } from '#src/handlers/4dayweek.js';

const locFixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/locations', name), 'utf8');

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('@jobbot/core/config', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const handlerMod = await import('#src/handlers/4dayweek.js');
  const locMod = await import('@jobbot/core/location/location');
  return {
    handler: handlerMod.fourDayWeekHandler,
    locationExcluded: locMod.locationExcluded,
  };
}

describe('fourDayWeekHandler.parseLocation', () => {
  const p = (html: string) => fourDayWeekHandler.parseLocation!(html);

  it('joins the rows under the Location section', () => {
    expect(p(locFixture('4dayweek-detail-1.html'))).toMatch(/Remote/);
    expect(p(locFixture('4dayweek-detail-1.html'))).toMatch(/USA/);
  });

  it('returns null when there is no Location section', () => {
    expect(p('<div></div>')).toBeNull();
  });
});

describe('fourDayWeekHandler location filtering', () => {
  it('excludes a USA-only posting when EXCLUDED_LOCATIONS=usa', async () => {
    const { handler, locationExcluded } = await withExcluded(['usa']);
    const loc = handler.parseLocation!(locFixture('4dayweek-detail-1.html'));
    expect(locationExcluded(loc)).toBe(true);
  });

  it('keeps the entry when excluding india', async () => {
    const { handler, locationExcluded } = await withExcluded(['india']);
    const loc = handler.parseLocation!(locFixture('4dayweek-detail-1.html'));
    expect(locationExcluded(loc)).toBe(false);
  });
});
