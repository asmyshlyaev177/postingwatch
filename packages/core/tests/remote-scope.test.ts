import { describe, it, expect } from 'vitest';
import { scoreRemote, matchesAllowedLocation } from '#src/remote-scope.js';

// The merged bench (scripts/llm-bench/merged.eval.ts) measures whether the model
// extracts {isRemote, hiringScope, locations} correctly; these tests pin what
// the policy does with them once extracted, without needing a model.
//
// ALLOWED / MIN mirror the shipped .env (ALLOWED_LOCATIONS=Georgia,Tbilisi,
// REMOTE_SCOPE_MIN_LOCATIONS=3) but are passed explicitly so the suite doesn't
// move when .env does.
const ALLOWED = ['georgia', 'tbilisi'];
const MIN = 3;
const score = (p: Record<string, unknown>) => scoreRemote(p, ALLOWED, MIN);

describe('scoreRemote — the remote half', () => {
  it('passes a remote role through', () => {
    expect(score({ isRemote: true, hiringScope: 'worldwide' }).isRemote).toBe(true);
  });

  it('coerces a stringified boolean', () => {
    expect(score({ isRemote: 'true', hiringScope: 'worldwide' }).isRemote).toBe(true);
    expect(score({ isRemote: 'false', hiringScope: 'worldwide' }).isRemote).toBe(false);
  });

  it('treats a missing/garbled isRemote as onsite rather than guessing', () => {
    expect(score({ hiringScope: 'worldwide' }).isRemote).toBe(false);
  });

  it('reports "onsite" as the reason when the role is not remote', () => {
    expect(score({ isRemote: false, hiringScope: 'worldwide' }).reason).toBe('onsite');
  });
});

describe('scoreRemote — the geo half', () => {
  it('passes a worldwide role', () => {
    const r = score({ isRemote: true, hiringScope: 'worldwide', locations: [] });
    expect(r).toMatchObject({ geoOk: true, kind: 'worldwide', reason: 'worldwide' });
  });

  it('holds back a single-country role — the case that motivated this gate', () => {
    const r = score({ isRemote: true, hiringScope: 'limited', locations: ['United States'] });
    expect(r.geoOk).toBe(false);
    expect(r.reason).toBe('geo[United States]');
  });

  it('holds back two named countries (below the threshold)', () => {
    expect(
      score({ isRemote: true, hiringScope: 'limited', locations: ['Poland', 'Germany'] }).geoOk,
    ).toBe(false);
  });

  it('passes a role open to three or more places (EU / LatAm / US)', () => {
    const r = score({ isRemote: true, hiringScope: 'limited', locations: ['EU', 'LatAm', 'USA'] });
    expect(r).toMatchObject({ geoOk: true, reason: 'multi[3]' });
  });

  it('passes a limited role that names an allowed location', () => {
    const r = score({ isRemote: true, hiringScope: 'limited', locations: ['Georgia'] });
    expect(r).toMatchObject({ geoOk: true, reason: 'allowed[Georgia]' });
  });

  it('passes when an allowed location is one of several', () => {
    const r = score({
      isRemote: true,
      hiringScope: 'limited',
      locations: ['Armenia', 'Georgia'],
    });
    expect(r.geoOk).toBe(true);
  });

  // A region is not one place — "EMEA" is forty countries — so one that covers
  // the applicant makes the posting reachable on its own.
  it('passes a region that covers an allowed location', () => {
    for (const region of ['EMEA', 'Europe', 'Eastern Europe', 'CIS', 'Caucasus']) {
      const r = score({ isRemote: true, hiringScope: 'limited', locations: [region] });
      expect(r.geoOk, region).toBe(true);
      expect(r.reason).toContain('region[');
    }
  });

  it('finds the region inside a longer location string', () => {
    expect(
      score({ isRemote: true, hiringScope: 'limited', locations: ['Region: Europe - CET (+1/-1)'] })
        .geoOk,
    ).toBe(true);
  });

  it('holds back a region that does NOT cover the applicant', () => {
    for (const region of ['LatAm', 'APAC', 'North America', 'Middle East']) {
      expect(
        score({ isRemote: true, hiringScope: 'limited', locations: [region] }).geoOk,
        region,
      ).toBe(false);
    }
  });

  it('holds back the EU — Georgia is not a member', () => {
    expect(score({ isRemote: true, hiringScope: 'limited', locations: ['EU'] }).geoOk).toBe(false);
  });

  it('counts an unreachable region as one place toward the breadth threshold', () => {
    expect(
      score({ isRemote: true, hiringScope: 'limited', locations: ['LatAm', 'United States'] })
        .geoOk,
    ).toBe(false);
    expect(
      score({
        isRemote: true,
        hiringScope: 'limited',
        locations: ['LatAm', 'United States', 'Canada'],
      }).geoOk,
    ).toBe(true);
  });

  // The prompt reports a worldwide posting as hiringScope "worldwide"; a model that writes the
  // scope into the list has named no place, so it is not a restriction either.
  it('reads "Worldwide" or "Anywhere" in the list as no place at all', () => {
    for (const loc of ['Worldwide', 'Anywhere', 'Global']) {
      const r = score({ isRemote: true, hiringScope: 'limited', locations: [loc] });
      expect(r, loc).toMatchObject({ geoOk: true, locations: [], reason: 'unspecified' });
    }
  });
});

describe('scoreRemote — no geography in the posting at all', () => {
  it('keeps a posting that states no geography at all (fail-open)', () => {
    const r = score({ isRemote: true, hiringScope: 'unspecified', locations: [] });
    expect(r).toMatchObject({ geoOk: true, kind: 'unspecified', reason: 'unspecified' });
  });

  it('keeps a "limited" verdict that names nothing — no better evidence than silence', () => {
    const r = score({ isRemote: true, hiringScope: 'limited', locations: [] });
    expect(r).toMatchObject({ geoOk: true, kind: 'unspecified' });
  });

  it('keeps a posting the model answered with no scope field at all (old prompt shape)', () => {
    expect(score({ isRemote: true }).geoOk).toBe(true);
  });

  it('keeps a posting when the model omits locations entirely', () => {
    expect(score({ isRemote: true, hiringScope: 'limited' }).geoOk).toBe(true);
    expect(score({ isRemote: true, hiringScope: 'unspecified' }).geoOk).toBe(true);
  });

  // The model is a small local one; it does answer with junk sometimes. None of
  // it may crash the gate, and none of it may invent a restriction.
  it('survives a malformed locations field', () => {
    for (const locations of [
      null,
      undefined,
      0,
      false,
      {},
      'null',
      'none',
      'N/A',
      [null],
      [''],
      ['   '],
      [{}],
      ['unspecified'],
      ['Unknown'],
      ['-'],
    ]) {
      const r = score({ isRemote: true, hiringScope: 'limited', locations });
      expect(r.geoOk, JSON.stringify(locations)).toBe(true);
    }
  });

  it('unwraps a place the model wrapped in an object', () => {
    const r = score({
      isRemote: true,
      hiringScope: 'limited',
      locations: [{ country: 'France' }, { name: 'Germany' }],
    });
    expect(r.locations).toEqual(['France', 'Germany']);
    expect(r.geoOk).toBe(false);
  });

  it('ignores an absurdly long location string rather than trusting it', () => {
    const r = score({ isRemote: true, hiringScope: 'limited', locations: ['x'.repeat(200)] });
    expect(r).toMatchObject({ geoOk: true, kind: 'unspecified' });
  });

  it('survives an entirely empty model answer', () => {
    expect(score({})).toMatchObject({ isRemote: false, geoOk: true });
  });

  it('scores geography even when the role is not remote (reason reports onsite)', () => {
    const r = score({ isRemote: false, hiringScope: 'limited', locations: ['United States'] });
    expect(r).toMatchObject({ isRemote: false, geoOk: false, reason: 'onsite' });
  });

  it('counts places case-insensitively and ignores duplicate spellings', () => {
    const r = score({
      isRemote: true,
      hiringScope: 'limited',
      locations: ['United States', 'united states', 'U.S.A.', 'USA'],
    });
    // "United States"/"united states" and "U.S.A."/"USA" collapse to two.
    expect(r.locations).toEqual(['United States', 'U.S.A.']);
    expect(r.geoOk).toBe(false);
  });

  it('accepts a comma-joined string when the model ignores the array contract', () => {
    const r = score({ isRemote: true, hiringScope: 'limited', locations: 'EU, LatAm, US' });
    expect(r.locations).toEqual(['EU', 'LatAm', 'US']);
    expect(r.geoOk).toBe(true);
  });
});

describe('matchesAllowedLocation', () => {
  it('matches the country', () => {
    expect(matchesAllowedLocation('Georgia', ALLOWED)).toBe(true);
  });

  it('matches a city needle that resolves to no country', () => {
    expect(matchesAllowedLocation('Tbilisi', ALLOWED)).toBe(true);
    expect(matchesAllowedLocation('Tbilisi, Georgia', ALLOWED)).toBe(true);
  });

  // The trap: Georgia is also a US state, and a US-only job is exactly what
  // this gate exists to hold back.
  it('does not match the US state', () => {
    expect(matchesAllowedLocation('Atlanta, Georgia, US', ALLOWED)).toBe(false);
    expect(matchesAllowedLocation('Georgia, United States', ALLOWED)).toBe(false);
  });

  it('does not match a substring of another word', () => {
    expect(matchesAllowedLocation('Georgian Bay, Ontario, Canada', ALLOWED)).toBe(false);
  });

  it('does not match an unrelated country', () => {
    expect(matchesAllowedLocation('Germany', ALLOWED)).toBe(false);
  });
});
