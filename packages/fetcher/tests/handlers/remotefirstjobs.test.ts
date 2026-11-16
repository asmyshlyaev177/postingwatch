import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { remotefirstjobsHandler } from '#src/handlers/remotefirstjobs.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const indiaDetail = fixture('remotefirstjobs-detail-india.html');
// 2026-11-16: the board marks most posting pages noindex and ships them without the
// JobPosting JSON-LD (13 of 14 read that day); the header still shows date, company, places.
const noindexDetail = fixture('remotefirstjobs-detail-noindex.html');

describe('remotefirstjobsHandler on a page without the JobPosting JSON-LD', () => {
  it('reads company and date off the header', () => {
    const page = remotefirstjobsHandler.parseDetailPage!(
      noindexDetail,
      'https://remotefirstjobs.com/',
    );
    expect(page.company).toBe('Topaz Otter');
    expect(page.date).toBe('2026-11-13T13:54:56Z');
    expect(page.description).toContain('Help Us Build The Future of Travel');
  });

  it('reads every place badge, each its own place', () => {
    expect(remotefirstjobsHandler.parseLocation!(noindexDetail)).toBe('United Kingdom; Spain');
  });

  it('names no place when the header shows none', () => {
    const withoutBadges = noindexDetail.replaceAll('href="/jobs/locations/', 'href="/jobs/x-');
    expect(remotefirstjobsHandler.parseLocation!(withoutBadges)).toBeNull();
  });
});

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
