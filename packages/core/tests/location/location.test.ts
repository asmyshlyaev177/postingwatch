import { describe, it, expect, vi } from 'vitest';
import { resolveLocationCountries, toCountryCode } from '#src/location/country-resolve.js';
import { cityReadings } from '#src/location/cities.js';
import { locationExclusion } from '#src/location/excluded.js';

// ── Offline gazetteer resolver ───────────────────────────────────────────────

describe('resolveLocationCountries', () => {
  const codes = (s: string) => [...resolveLocationCountries(s)].sort();

  it('resolves a 3-letter ISO code (the motivating case)', () => {
    expect(codes('Hiring Remotely in Hinjawadi, Pune, Mahārāshtra, IND')).toEqual(['IN']);
  });

  it('resolves a subdivision name with diacritics', () => {
    expect(codes('Pune, Mahārāshtra')).toEqual(['IN']);
  });

  it('resolves a full country name', () => {
    expect(codes('Bengaluru, Karnataka, India')).toEqual(['IN']);
  });

  it('resolves a multi-word country name', () => {
    expect(codes('Remote - United States')).toEqual(['US']);
  });

  it('resolves a trailing 2-letter country code', () => {
    expect(codes('San Francisco, CA, US')).toEqual(['US']);
    expect(codes('Berlin, DE')).toEqual(['DE']);
  });

  it('does NOT treat a trailing US state abbreviation as a country', () => {
    // "CA" alone is California, not Canada — must stay unresolved (→ LLM fallback).
    expect(codes('San Francisco, CA')).toEqual([]);
  });

  it('ignores lowercase English words that collide with ISO codes', () => {
    // "and" → AND (Andorra), "can" → CAN (Canada) only when UPPERCASE.
    expect(codes('Research and Development, Remote')).toEqual([]);
  });

  it('returns empty for a country-less remote string', () => {
    expect(codes('Fully remote')).toEqual([]);
    expect(codes('')).toEqual([]);
  });

  it('resolves UK / Poland / Netherlands', () => {
    expect(codes('London, United Kingdom')).toEqual(['GB']);
    expect(codes('Kraków, Lesser Poland, Poland')).toEqual(['PL']);
    expect(codes('Amsterdam, Netherlands')).toEqual(['NL']);
  });

  it('extracts EVERY country from a multi-country listing', () => {
    // Remote roles hireable from several countries — incl. short forms like
    // "Moldova" that live under a formal name in the ISO data.
    expect(codes('Poland, Moldova, Georgia')).toEqual(['GE', 'MD', 'PL']);
    expect(codes('Remote (Poland, Germany, Netherlands)')).toEqual(['DE', 'NL', 'PL']);
    expect(codes('India, United States')).toEqual(['IN', 'US']);
  });
});

// ── Lenient single-entry resolver (for EXCLUDED_LOCATIONS) ────────────────────

describe('toCountryCode', () => {
  it('resolves names, alpha-2, and alpha-3 forms', () => {
    expect(toCountryCode('india')).toBe('IN');
    expect(toCountryCode('us')).toBe('US');
    expect(toCountryCode('usa')).toBe('US');
    expect(toCountryCode('united states')).toBe('US');
    expect(toCountryCode('pakistan')).toBe('PK');
    expect(toCountryCode('uk')).toBe('GB');
  });

  it('returns null for a non-country needle (stays a literal match)', () => {
    expect(toCountryCode('san francisco')).toBeNull();
    expect(toCountryCode('')).toBeNull();
  });
});

// ── The exclusion rule, without config: the browser extension runs it too ─────

describe('locationExclusion', () => {
  const ex = (location: string, excluded: string[]) =>
    locationExclusion(location, excluded, cityReadings);

  it('excludes a place certainly in an excluded country, or naming an excluded town', () => {
    expect(ex('Bengaluru, Karnataka, India', ['nepal', 'india'])).toBe('excluded');
    expect(ex('Pune, Maharashtra', ['india'])).toBe('excluded');
    expect(ex('United Kingdom', ['uk'])).toBe('excluded');
    expect(ex('IN', ['india'])).toBe('excluded');
    expect(ex('Greater Bengaluru Area', ['bengaluru'])).toBe('excluded');
    expect(ex('San Francisco, CA', ['san francisco'])).toBe('excluded');
    expect(ex('Indianapolis, Indiana', ['india'])).toBe('not-excluded');
  });

  // The old rule read "South", "East" and "West" as Cameroon's regions and dropped these.
  it("keeps places that merely share a word with an excluded country's region", () => {
    expect(ex('Rotterdam, South Holland, Netherlands', ['cameroon'])).toBe('not-excluded');
    expect(ex('South San Francisco, CA, US', ['cameroon'])).toBe('not-excluded');
    expect(ex('East Midlands, England, United Kingdom', ['cameroon'])).toBe('not-excluded');
    expect(ex('Atlanta, Georgia, United States', ['georgia'])).toBe('not-excluded');
  });

  it('keeps a list unless every place on it is excluded', () => {
    expect(ex('Poland - Romania - Ukraine', ['ukraine'])).toBe('not-excluded');
    expect(ex('Taiwan, Malaysia, Philippines', ['malaysia'])).toBe('not-excluded');
    expect(ex('Europe, South Africa, UK', ['south africa'])).toBe('not-excluded');
    expect(ex('Bangalore / Berlin', ['india'])).toBe('not-excluded');
    expect(ex('Remote - India, Pakistan', ['india', 'pakistan'])).toBe('excluded');
  });

  it('leaves to the model a place whose readings fall on both sides of the list', () => {
    expect(ex('Kochi', ['india'])).toBe('uncertain');
    expect(ex('Hyderabad', ['india'])).toBe('uncertain');
    expect(ex('Hyderabad', ['india', 'pakistan'])).toBe('excluded');
    expect(ex('Search by Location', ['india'])).toBe('uncertain');
  });

  it('excludes nothing for a posting naming no place, a worldwide one, or an empty list', () => {
    expect(ex('Remote', ['india'])).toBe('not-excluded');
    expect(ex('Worldwide', ['india'])).toBe('not-excluded');
    expect(ex('Anywhere in the World', ['india'])).toBe('not-excluded');
    expect(ex('Remote - Global Anywhere', ['india'])).toBe('not-excluded');
    expect(ex('Europe', ['india'])).toBe('not-excluded');
    expect(ex('India', [])).toBe('not-excluded');
  });

  // A region may hire outside the list, and the model judges where a remote one reaches.
  it('never excludes a region, even one wholly inside the list', () => {
    for (const region of ['Asia', 'South Asia', 'Asia Pacific', 'APAC']) {
      expect(ex(region, ['india']), region).toBe('not-excluded');
    }
    expect(ex('DACH', ['germany', 'austria', 'switzerland'])).toBe('not-excluded');
  });

  it('is certain less often without the city list, as the extension runs it', () => {
    expect(locationExclusion('Bengaluru, Karnataka, India', ['india'])).toBe('excluded');
    expect(locationExclusion('Kochi', ['india'])).toBe('not-excluded');
  });
});

// ── placeExclusion with the config list ───────────────────────────────────────

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('#src/config.js', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const loc = await import('#src/location/location.js');
  return loc;
}

describe('placeExclusion with the configured list', () => {
  it('excludes a job in India when EXCLUDED_LOCATIONS=india, via the ISO3 tail', async () => {
    const { placeExclusion } = await withExcluded(['india']);
    expect(placeExclusion('Hiring Remotely in Hinjawadi, Pune, Mahārāshtra, IND')).toBe('excluded');
  });

  it('keeps a US job when only India is excluded, and an unknown place', async () => {
    const { placeExclusion } = await withExcluded(['india']);
    expect(placeExclusion('San Francisco, CA, US')).toBe('not-excluded');
    expect(placeExclusion(null)).toBe('not-excluded');
    expect(placeExclusion('')).toBe('not-excluded');
  });

  it('keeps everything when EXCLUDED_LOCATIONS is empty', async () => {
    const { placeExclusion } = await withExcluded([]);
    expect(placeExclusion('Hinjawadi, Pune, Mahārāshtra, IND')).toBe('not-excluded');
  });

  it('exposes the excluded countries, each with the entry naming it; a city names none', async () => {
    const { excludedCountryCodes, countryExcluded } = await withExcluded([
      'india',
      'bengaluru',
      'usa',
    ]);
    expect(Object.fromEntries(excludedCountryCodes())).toEqual({ IN: 'india', US: 'usa' });
    expect(countryExcluded('IN')).toBe(true);
    expect(countryExcluded('DE')).toBe(false);
    expect(countryExcluded(null)).toBe(false);
  });
});
