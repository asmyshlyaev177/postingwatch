import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { remotefirstjobsHandler } from '#src/handlers/remotefirstjobs.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const indiaDetail = fixture('remotefirstjobs-detail-india.html');

describe('remotefirstjobsHandler.parseLocation', () => {
  const p = (html: string) => remotefirstjobsHandler.parseLocation!(html);

  it('reads applicantLocationRequirements for a remote (TELECOMMUTE) posting with no jobLocation', () => {
    // Live page exposes only applicantLocationRequirements: [{Country: India}].
    expect(p(indiaDetail)).toBe('India');
  });

  it('returns null for empty html', () => {
    expect(p('')).toBeNull();
  });
});

describe('remotefirstjobsHandler location filtering', () => {
  it('excludes the India remote posting when EXCLUDED_LOCATIONS=india', async () => {
    vi.resetModules();
    vi.doMock('@postingwatch/core/config', () => ({
      config: { excludedLocations: ['india'], dataDir: '/tmp' },
    }));
    const handlerMod = await import('#src/handlers/remotefirstjobs.js');
    const locMod = await import('@postingwatch/core/location/location');
    const loc = handlerMod.remotefirstjobsHandler.parseLocation!(indiaDetail);
    expect(locMod.placeExclusion(loc) === 'excluded').toBe(true);
  });
});
