import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { workingnomadsHandler } from '#src/handlers/workingnomads.js';

const locFixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/locations', name), 'utf8');

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('@postingwatch/core/config', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const handlerMod = await import('#src/handlers/workingnomads.js');
  const locMod = await import('@postingwatch/core/location/location');
  return {
    handler: handlerMod.workingnomadsHandler,
    locationExcluded: (loc: string | null) => locMod.placeExclusion(loc) === 'excluded',
  };
}

describe('workingnomadsHandler.parseLocation', () => {
  const p = (html: string) => workingnomadsHandler.parseLocation!(html);

  it('reads the .jd-meta-line row marked by a fa-map-marker icon', () => {
    expect(p(locFixture('workingnomads-detail-1.html'))).toBe('EMEA, CET +/- 3 hours');
    expect(p(locFixture('workingnomads-detail-2.html'))).toBe(
      'Europe, North America, Latin America, APAC',
    );
  });

  it('ignores other meta rows (employment type, seniority, posted)', () => {
    const html = `
      <div class="jd-meta-line"><div class="jd-meta-icon"><i class="fa fa-clock-o"></i></div><span>Full-time</span></div>
      <div class="jd-meta-line"><div class="jd-meta-icon"><i class="fa fa-briefcase"></i></div><span>Senior Level</span></div>
    `;
    expect(p(html)).toBeNull();
  });
});

describe('workingnomadsHandler location filtering', () => {
  it('excludes an EMEA entry when EXCLUDED_LOCATIONS=emea', async () => {
    const { handler, locationExcluded } = await withExcluded(['emea']);
    const loc = handler.parseLocation!(locFixture('workingnomads-detail-1.html'));
    expect(locationExcluded(loc)).toBe(true);
  });

  it('keeps a multi-region entry when excluding india', async () => {
    const { handler, locationExcluded } = await withExcluded(['india']);
    const loc = handler.parseLocation!(locFixture('workingnomads-detail-2.html'));
    expect(locationExcluded(loc)).toBe(false);
  });
});
