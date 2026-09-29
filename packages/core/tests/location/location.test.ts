import { describe, it, expect, vi } from 'vitest';
import { resolveLocationCountries, toCountryCode } from '#src/location/country-resolve.js';
import { matchesExcludedLocation } from '#src/location/excluded.js';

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

describe('matchesExcludedLocation', () => {
  it('names the entry a place names as a whole word, in any case', () => {
    expect(matchesExcludedLocation('Bengaluru, Karnataka, India', ['nepal', 'india'])).toBe(
      'india',
    );
    expect(matchesExcludedLocation('Greater Bengaluru Area', ['bengaluru'])).toBe('bengaluru');
    expect(matchesExcludedLocation('Indianapolis, Indiana', ['india'])).toBeNull();
  });

  it('names the entry for a country the place resolves to', () => {
    expect(matchesExcludedLocation('Pune, Maharashtra', ['india'])).toBe('india');
    expect(matchesExcludedLocation('United Kingdom', ['uk'])).toBe('uk');
  });

  it('never excludes an unknown place, and nothing on an empty list', () => {
    expect(matchesExcludedLocation(null, ['india'])).toBeNull();
    expect(matchesExcludedLocation('', ['india'])).toBeNull();
    expect(matchesExcludedLocation('India', [])).toBeNull();
  });
});

// ── locationExcluded integration (country resolution + literal needles) ───────

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('#src/config.js', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const loc = await import('#src/location/location.js');
  return loc;
}

describe('locationExcluded with country resolution', () => {
  it('excludes a job in India when EXCLUDED_LOCATIONS=india, via the ISO3 tail', async () => {
    const { locationExcluded } = await withExcluded(['india']);
    expect(locationExcluded('Hiring Remotely in Hinjawadi, Pune, Mahārāshtra, IND')).toBe(true);
  });

  it('excludes via subdivision name (Maharashtra → India)', async () => {
    const { locationExcluded } = await withExcluded(['india']);
    expect(locationExcluded('Pune, Maharashtra')).toBe(true);
  });

  it('keeps a US job when only India is excluded', async () => {
    const { locationExcluded } = await withExcluded(['india']);
    expect(locationExcluded('San Francisco, CA, US')).toBe(false);
  });

  it('still honours literal city/region needles the gazetteer cannot resolve', async () => {
    const { locationExcluded } = await withExcluded(['san francisco']);
    expect(locationExcluded('San Francisco, CA')).toBe(true);
  });

  it('keeps everything when EXCLUDED_LOCATIONS is empty', async () => {
    const { locationExcluded } = await withExcluded([]);
    expect(locationExcluded('Hinjawadi, Pune, Mahārāshtra, IND')).toBe(false);
  });

  it('excludes a multi-country listing when ANY one country is excluded', async () => {
    // "Poland, Moldova, Georgia" with Georgia excluded → drop, even though
    // Poland and Moldova are acceptable. One excluded country is enough.
    const { locationExcluded } = await withExcluded(['georgia']);
    expect(locationExcluded('Poland, Moldova, Georgia')).toBe(true);
  });

  it('keeps a multi-country listing when none of the countries are excluded', async () => {
    const { locationExcluded } = await withExcluded(['india']);
    expect(locationExcluded('Poland, Moldova, Georgia')).toBe(false);
  });

  it('excludes a multi-country listing via a non-name form (ISO3) too', async () => {
    const { locationExcluded } = await withExcluded(['india']);
    expect(locationExcluded('Remote — Poland, Germany, IND')).toBe(true);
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
