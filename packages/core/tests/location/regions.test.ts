import { describe, it, expect } from 'vitest';
import { resolveRegion, isWorldwideRegion, REGION_NAMES } from '#src/location/regions.js';

describe('resolveRegion', () => {
  it('resolves the regions postings actually hire by', () => {
    expect(resolveRegion('EMEA')?.name).toBe('EMEA');
    expect(resolveRegion('Europe')?.name).toBe('Europe');
    expect(resolveRegion('LatAm')?.name).toBe('LatAm');
    expect(resolveRegion('Latin America')?.name).toBe('LatAm');
    expect(resolveRegion('Asia-Pacific')?.name).toBe('APAC');
    expect(resolveRegion('European Union')?.name).toBe('EU');
  });

  it('finds the region inside a longer location string', () => {
    expect(resolveRegion('Remote, Eastern Europe')?.name).toBe('Eastern Europe');
    expect(resolveRegion('Region: Europe - CET (+1/-1)')?.name).toBe('Europe');
  });

  it('prefers the longest matching alias', () => {
    // "eastern europe" must win over the "europe" substring.
    expect(resolveRegion('Eastern Europe')?.name).toBe('Eastern Europe');
    expect(resolveRegion('Central and Eastern Europe')?.name).toBe('Central and Eastern Europe');
  });

  it('does not read "EU" out of "Europe" or a country out of a region', () => {
    expect(resolveRegion('Europe')?.name).not.toBe('EU');
    expect(resolveRegion('Georgia')).toBeNull();
    expect(resolveRegion('United States')).toBeNull();
    expect(resolveRegion('')).toBeNull();
  });

  // Recruiting usage, deliberately not UN M49 — a posting saying "Remote, Europe"
  // means to include Tbilisi, while M49 files Georgia under Western Asia.
  it('counts the transcontinental countries as European', () => {
    for (const region of ['Europe', 'EMEA', 'Eastern Europe', 'CIS', 'Caucasus']) {
      expect(resolveRegion(region)?.countries.has('GE')).toBe(true);
    }
    expect(resolveRegion('Europe')?.countries.has('TR')).toBe(true);
  });

  it('keeps the EU to its 27 members — Georgia is not one', () => {
    const eu = resolveRegion('EU')!;
    expect(eu.countries.size).toBe(27);
    expect(eu.countries.has('GE')).toBe(false);
    expect(eu.countries.has('GB')).toBe(false);
    expect(eu.countries.has('PL')).toBe(true);
  });

  it('every alias points at a defined region', () => {
    for (const name of REGION_NAMES) {
      expect(resolveRegion(name)).not.toBeNull();
    }
  });
});

describe('isWorldwideRegion', () => {
  it('recognises no-limit phrasings', () => {
    for (const s of [
      'Worldwide',
      'Anywhere',
      'Global',
      'any country',
      'International',
      'any timezone',
      'all time zones',
    ]) {
      expect(isWorldwideRegion(s), s).toBe(true);
    }
  });

  it('recognises a borderless company setup', () => {
    for (const s of [
      'globally distributed team',
      'fully distributed team',
      'geographically distributed workforce',
      'distributed company',
      'internationally distributed organisation',
      'fully distributed',
      'async-first',
      'async first',
      'remote-first',
      'our team spans 13 countries',
      '600+ fully remote people in 60+ countries',
    ]) {
      expect(isWorldwideRegion(s), s).toBe(true);
    }
  });

  // "distributed systems" is in half the backend postings on earth; matching it
  // would mark every one of them as hiring worldwide.
  it('does not fire on "distributed" as a technical term', () => {
    for (const s of [
      'experience with distributed systems',
      'distributed databases and message queues',
      'distributed tracing',
      'distributed caching at scale',
      'event-driven distributed architecture',
    ]) {
      expect(isWorldwideRegion(s), s).toBe(false);
    }
  });

  it('does not fire on an ordinary place', () => {
    expect(isWorldwideRegion('United States')).toBe(false);
    expect(isWorldwideRegion('EMEA')).toBe(false);
    expect(isWorldwideRegion('')).toBe(false);
  });
});
