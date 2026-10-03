import { describe, it, expect } from 'vitest';
import { cityReadings } from '#src/location/cities.js';
import { locationVerdict, resolvePlaces } from '#src/location/place-resolve.js';
import type { CityReadings } from '#src/location/place-resolve.js';
import { ALL_CASES, NO_COUNTRY } from './place-cases.js';

const certainOf = (location: string, cities?: CityReadings) => {
  const places = resolvePlaces(location, cities);
  return {
    countries: [...new Set(places.flatMap((p) => p.countries ?? []))].sort(),
    isCertain: places.length > 0 && places.every((p) => p.countries !== null),
  };
};

const cases = Object.entries(ALL_CASES).flatMap(([group, list]) =>
  list.map((c) => ({ group, ...c })),
);

// Left to the LLM, which reads the whole posting: nothing in the string settles these.
const DEFERRED = new Set([
  // Five countries have a San Francisco, and "Bay Area" names none of them.
  'San Francisco Bay Area',
  // ISO names the district "Distrito Capital de Bogotá"; the exact name is Venezuela's.
  'Bogotá, Distrito Capital, Colombia',
  // GeoNames keeps native-script names for some big cities only.
  '東京',
  '서울',
  '台北',
  'أبو ظبي',
  // A label glued to the list reads as a place nobody knows.
  'Select locationVietnamMalaysiaAustraliaThailandHongkong',
  // The stated country has no Tbilisi: either part may be wrong.
  'Tbilisi, Georgia, United States',
]);

describe('resolvePlaces', () => {
  // A certain answer drops a posting before the LLM sees it, so a wrong one is never recovered.
  it.each(cases)('names no wrong country for $location ($group)', ({ location, countries }) => {
    for (const cities of [cityReadings, undefined]) {
      expect(certainOf(location, cities).countries.every((c) => countries.includes(c))).toBe(true);
    }
  });

  it.each(cases.filter((c) => !DEFERRED.has(c.location) && c.group !== 'NO_COUNTRY'))(
    'is certain of $location ($group)',
    ({ location, countries }) => {
      expect(certainOf(location, cityReadings)).toEqual({ countries, isCertain: true });
    },
  );

  it.each(NO_COUNTRY)('names no country for $location', ({ location }) => {
    expect(certainOf(location, cityReadings).countries).toEqual([]);
  });

  // 3,000 spaces took 5 s once: the API and the extension run this on every location.
  it('reads a location padded with thousands of spaces at once', () => {
    const started = performance.now();
    expect(certainOf(`Remote${' '.repeat(3000)}India`).countries).toEqual(['IN']);
    expect(performance.now() - started).toBeLessThan(250);
  });
});

describe('locationVerdict', () => {
  const verdict = (location: string, allowed = ['tbilisi', 'georgia']) =>
    locationVerdict(location, allowed, cityReadings);

  it.each([
    'Atlanta, Georgia, United States',
    'Athens, Georgia',
    'Berlin, Germany',
    // Neither reading is Georgia, so which one it is does not matter.
    'Paris',
    'San Francisco Bay Area',
    'North America',
    // Its parts disagree (Colombia, Venezuela), but neither is Georgia.
    'Bogotá, Distrito Capital, Colombia',
  ])('drops %j: no reading of it is an allowed place', (location) => {
    expect(verdict(location)).toBe('not-allowed');
  });

  it.each([
    'Tbilisi, Georgia, United States',
    'Georgia',
    'Tbilisi',
    'Batumi, Georgia',
    'Georgia, Armenia, Kazakhstan, Kyrgyzstan, Uzbekistan',
    'Atlanta, Georgia, US; Tbilisi',
  ])('keeps %j: it names an allowed place nothing rules out', (location) => {
    expect(verdict(location)).toBe('allowed');
  });

  it.each(['EMEA', 'Search by Location', '東京', 'Remote'])(
    'leaves %j to the LLM: it may lie in an allowed place',
    (location) => {
      expect(verdict(location)).toBe('uncertain');
    },
  );

  // Its parts disagree, so every country they name stays possible, Georgia included.
  it('leaves a region to the LLM, even one sharing a name with a district elsewhere', () => {
    expect(locationVerdict('APAC', ['singapore'], cityReadings)).toBe('uncertain');
    expect(locationVerdict('APAC', ['tbilisi', 'georgia'], cityReadings)).toBe('not-allowed');
  });

  it('keeps a Tbilisi beside "United States" with only the country allowed', () => {
    expect(verdict('Tbilisi, Georgia, United States', ['georgia'])).toBe('allowed');
  });

  it('leaves a place in a town’s country to the LLM when only the town is allowed', () => {
    expect(verdict('Georgia', ['tbilisi'])).toBe('uncertain');
    expect(verdict('Batumi, Georgia', ['tbilisi'])).toBe('uncertain');
    expect(verdict('London Area, United Kingdom', ['tbilisi'])).toBe('not-allowed');
  });
});
