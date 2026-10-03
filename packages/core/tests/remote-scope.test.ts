import { describe, it, expect } from 'vitest';
import { scoreRemote, matchesAllowedLocation } from '#src/remote-scope.js';
import { isWorldwideRegion } from '#src/location/regions.js';

// The bench (scripts/llm-bench/isremote.eval.ts) measures whether the model
// extracts {isRemote, hiringScope, locations} correctly; these tests pin what
// the policy does with them once extracted, without needing a model.
//
// ALLOWED / MIN mirror the shipped .env (ALLOWED_LOCATIONS=Georgia,Tbilisi,
// REMOTE_SCOPE_MIN_LOCATIONS=3) but are passed explicitly so the suite doesn't
// move when .env does.
const ALLOWED = ['georgia', 'tbilisi'];
const MIN = 3;
const score = (p: Record<string, unknown>, body = '') => scoreRemote(p, body, ALLOWED, MIN);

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

  it('passes a location that names no limit at all', () => {
    const r = score({ isRemote: true, hiringScope: 'limited', locations: ['Worldwide'] });
    expect(r).toMatchObject({ geoOk: true, reason: 'worldwide[Worldwide]' });
  });

  // "Borderless setup" language. These pass either way (silence is fail-open),
  // but they must be read as GLOBAL, never as an inferred single country.
  it('reads a borderless setup as worldwide', () => {
    for (const loc of [
      'globally distributed team',
      'fully distributed',
      'async-first',
      'distributed company',
      'team spans 13 countries',
      'any timezone',
      'remote-first',
    ]) {
      const r = score({ isRemote: true, hiringScope: 'limited', locations: [loc] });
      expect(r.geoOk, loc).toBe(true);
      expect(r.reason, loc).toContain('worldwide[');
    }
  });

  // An explicit "work from anywhere" in the BODY beats a country the model
  // inferred from a working-hours line or the company's HQ. Real case:
  // chess.com says "100% remote (work from anywhere!)" and the 8b answered
  // ["United States"] off the "overlap with US Eastern" sentence.
  it('lets an unqualified "work from anywhere" in the body override a narrower verdict', () => {
    const parsed = { isRemote: true, hiringScope: 'limited', locations: ['United States'] };
    expect(score(parsed).geoOk).toBe(false);
    const r = score(
      parsed,
      'We are 100% remote (work from anywhere!). This role is open to candidates who can ' +
        'work with significant overlap with the US Eastern Time zone.',
    );
    expect(r).toMatchObject({ geoOk: true, kind: 'worldwide', reason: 'worldwide[body]' });
  });

  it('does not let a QUALIFIED "anywhere" override — "anywhere in Europe" names a place', () => {
    const parsed = { isRemote: true, hiringScope: 'limited', locations: ['LatAm'] };
    expect(score(parsed, 'Remote-first: work from anywhere in Latin America.').geoOk).toBe(false);
    expect(score(parsed, 'You may work from anywhere in Europe.').geoOk).toBe(false);
  });

  // "Work From Anywhere" is also a PERK, listed next to the gym membership.
  // Real case: Software Mind advertises it three lines above the real rule.
  it('does not let a "Work From Anywhere" perk override an explicit restriction', () => {
    const parsed = { isRemote: true, hiringScope: 'limited', locations: ['LatAm'] };
    const r = score(
      parsed,
      'Our Benefits: Educational resources. Flexible schedule and Work From Anywhere. ' +
        'Referral Program. We are accepting applications from LATAM countries.',
    );
    expect(r.geoOk).toBe(false);
  });

  it('lets any explicit applicant-location rule outrank the claim', () => {
    const parsed = { isRemote: true, hiringScope: 'limited', locations: ['United Kingdom'] };
    for (const body of [
      'Work from anywhere! Candidates must be located in the UK.',
      'Work from anywhere. You must reside in the United Kingdom.',
      'Work from anywhere — open to candidates in the UK only.',
      'Work from anywhere, but you must be authorized to work in the UK.',
    ]) {
      expect(score(parsed, body).geoOk, body).toBe(false);
    }
  });

  it('still reads "anywhere in the world" as global', () => {
    const parsed = { isRemote: true, hiringScope: 'limited', locations: ['United States'] };
    expect(score(parsed, 'Hire from anywhere in the world.').geoOk).toBe(true);
  });

  it('does not fire the body override on ordinary prose', () => {
    const parsed = { isRemote: true, hiringScope: 'limited', locations: ['United States'] };
    for (const body of [
      'You will build distributed systems that scale anywhere from 10 to 10,000 nodes.',
      'Our offices are anywhere you want a desk in Austin.',
      'We are a remote team headquartered in New York.',
    ]) {
      expect(score(parsed, body).geoOk, body).toBe(false);
    }
  });

  // "Distributed systems" is in half the backend postings on earth — it must not
  // be mistaken for a distributed *company*.
  it('does not read "distributed systems" as borderless', () => {
    const r = score({
      isRemote: true,
      hiringScope: 'limited',
      locations: ['United States'],
    });
    expect(r.geoOk).toBe(false);
    expect(isWorldwideRegion('experience with distributed systems at scale')).toBe(false);
    expect(isWorldwideRegion('distributed databases')).toBe(false);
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

// What lifts a board's excluded place: the model's own reading, never silence or the body regex.
describe('scoreRemote — modelReaches', () => {
  const reaches = (p: Record<string, unknown>, body = '') =>
    score({ isRemote: true, ...p }, body).modelReaches;

  it('is true when the model reads the posting as worldwide or naming a place that reaches here', () => {
    expect(reaches({ hiringScope: 'worldwide', locations: [] })).toBe(true);
    expect(reaches({ hiringScope: 'limited', locations: ['Georgia'] })).toBe(true);
    expect(reaches({ hiringScope: 'unspecified', locations: ['Europe'] })).toBe(true);
  });

  it('is false when the model names only places out of reach, or nothing at all', () => {
    expect(reaches({ hiringScope: 'limited', locations: ['India'] })).toBe(false);
    expect(reaches({ hiringScope: 'unspecified', locations: [] })).toBe(false);
    expect(reaches({ hiringScope: 'limited', locations: [] })).toBe(false);
  });

  it('is false when only the body\'s "work from anywhere" makes the verdict worldwide', () => {
    const r = score(
      { isRemote: true, hiringScope: 'limited', locations: ['India'] },
      'Flexible remote work environment, allowing you to work from anywhere.',
    );
    expect(r).toMatchObject({ geoOk: true, reason: 'worldwide[body]', modelReaches: false });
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
