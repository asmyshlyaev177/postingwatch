import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fourDayWeekHandler } from '#src/handlers/4dayweek.js';

const locFixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/locations', name), 'utf8');

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('@postingwatch/core/config', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const handlerMod = await import('#src/handlers/4dayweek.js');
  const locMod = await import('@postingwatch/core/location/location');
  return {
    handler: handlerMod.fourDayWeekHandler,
    locationExcluded: (loc: string | null) => locMod.placeExclusion(loc) === 'excluded',
  };
}

describe('fourDayWeekHandler.parseLocation', () => {
  const p = (html: string) => fourDayWeekHandler.parseLocation!(html);

  it('reads the place off the header chip, the arrangement being the work type', () => {
    expect(p(locFixture('4dayweek-detail-1.html'))).toBe('USA');
    expect(fourDayWeekHandler.parseWorkTypes!(locFixture('4dayweek-detail-1.html'))).toEqual([
      'remote',
    ]);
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

// Since the redesign the header chip reads "<arrangement> · <place>".
describe('fourDayWeekHandler header chip', () => {
  const page = (chip: string) =>
    '<section><h1>Sr. Software Engineer</h1><div>' +
    '<span class="inline-flex"><span aria-hidden="true"></span><span class="inline-flex">5 day week</span></span>' +
    `<span class="inline-flex"><span aria-hidden="true"></span><span class="inline-flex items-center gap-1.5">${chip}</span></span>` +
    '</div></section>';

  it('reads the arrangement and the place', () => {
    expect(fourDayWeekHandler.parseWorkTypes!(page('Remote · Bulgaria'))).toEqual(['remote']);
    expect(fourDayWeekHandler.parseLocation!(page('Remote · Bulgaria'))).toBe('Bulgaria');
    expect(fourDayWeekHandler.parseWorkTypes!(page('Hybrid · London, UK'))).toEqual(['hybrid']);
    expect(fourDayWeekHandler.parseLocation!(page('Remote · USA or Canada'))).toBe('USA or Canada');
  });

  it('is unknown without the chip', () => {
    expect(fourDayWeekHandler.parseWorkTypes!(page('Great Place to Work'))).toEqual([]);
  });
});
