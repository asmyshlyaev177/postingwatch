/**
 * The country a posting's location names, only when every part of it that names a place
 * agrees; anything less is uncertain, and the LLM reads the posting instead. The browser
 * extension bundles this: the city list is passed in, and it passes none.
 */
import {
  countryCoded,
  countryNamed,
  fold,
  placeAliasCountry,
  subdivisionsCoded,
  subdivisionsNamed,
} from './gazetteer.js';
import { isWorldwideRegion, resolveRegion } from './regions.js';
import type { WorkType } from '../types.js';

/** One way to read a name: as a country, a region of one (state, province) or a city in one. */
export interface Reading {
  country: string;
  kind: 'country' | 'region' | 'city';
  /** The region a region reading is, or a city lies in. */
  region?: string;
  regionCode?: string;
}

/** The server's city list: every city and region of that name, alternate names included. */
export type CityReadings = (name: string) => readonly Reading[];

export interface Place {
  text: string;
  /** Null when its parts disagree or none names a place; a list names each country it covers. */
  countries: string[] | null;
  /** Every country some reading allows ("Paris": FR, US); null when nothing bounds it. */
  possible: string[] | null;
}

// Words beside a place that name none: "Remote - US", "London Area", "Hiring Remotely in USA".
// Letter lookarounds, not \b: JS reads "ş" as a word boundary, which cut "in" out of "Chişinău".
const FILLER =
  /(?<![\p{L}\p{N}])(?:remote(?:ly)?|hiring|hybrid|on ?site|office|work from home|anywhere|any location|within location|greater|metropolitan|metropolitana|metro|area|region|regi[oó]n|division|e regi[aã]o|location_on)(?![\p{L}\p{N}])/giu;
// Lowercase only: "IN" is India.
const IN_WORD = /(?<![\p{L}\p{N}])in(?![\p{L}\p{N}])/gu;
const PLACE_SEPARATOR = /\s*(?:;|\||\s\/\s|\n|\s+or\s+)\s*/u;
const PART_SEPARATOR = /\s*(?:,|\s[-–]\s|[()•:])\s*/u;
const MIN_WORD_CHARS = 4;
// "East Midlands" is not Cameroon's East region: alone, a compass word names no place.
const COMPASS_WORDS = new Set(['north', 'south', 'east', 'west', 'central']);

const countryOf = (name: string): string | null => countryNamed(name) ?? countryCoded(name);

const isRegionWide = (name: string): boolean => !!resolveRegion(name) || isWorldwideRegion(name);

function readingsOfName(name: string, cities?: CityReadings): Reading[] {
  const country = countryOf(name) ?? placeAliasCountry(name);
  const readings: Reading[] = country ? [{ country, kind: 'country' }] : [];
  for (const sub of [...subdivisionsNamed(name), ...subdivisionsCoded(name)]) {
    readings.push({ country: sub.country, kind: 'region', region: sub.name, regionCode: sub.code });
  }
  // "Asia" and "Africa" are old names of small towns too; as a part, they name a continent.
  if (readings.length === 0 && isRegionWide(name)) return [];
  return [...readings, ...(cities?.(name) ?? [])];
}

const isSearchableWord = (word: string): boolean =>
  !COMPASS_WORDS.has(fold(word)) && (word.length >= MIN_WORD_CHARS || countryCoded(word) !== null);

/** "Pune Division" is Pune: failing the whole part, its longest known run of words. */
function readingsOfPart(part: string, cities?: CityReadings): Reading[] {
  const whole = readingsOfName(part, cities);
  if (whole.length > 0 || isRegionWide(part)) return whole;
  const words = part.split(' ');
  for (let n = Math.min(3, words.length - 1); n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      const run = words.slice(i, i + n).join(' ');
      if (n > 1 || isSearchableWord(run)) {
        const found = readingsOfName(run, cities);
        if (found.length > 0) return found;
      }
    }
  }
  return whole;
}

const partsOf = (text: string): string[] =>
  text
    .replace(FILLER, ' ')
    .replace(IN_WORD, ' ')
    .split(PART_SEPARATOR)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => /\p{L}/u.test(p));

/** A part a list names: a country, or every country of a region ("Europe, South Africa, UK"). */
function listedCountries(part: string): string[] | null {
  const country = countryOf(part);
  if (country) return [country];
  const region = resolveRegion(part);
  return region ? [...region.countries] : null;
}

const sameRegion = (city: Reading, region: Reading): boolean =>
  (!!city.regionCode && city.regionCode === region.regionCode) ||
  (!!city.region && fold(city.region) === fold(region.region ?? ''));

/** Country plus city: a region part, there only as a region, must hold one of the city's namesakes. */
function holdsCity(country: string, parts: Reading[][]): boolean {
  const inCountry = parts.map((p) => p.filter((r) => r.country === country));
  const cities = inCountry.filter((p) => p.some((r) => r.kind === 'city'));
  const regions = inCountry.filter((p) => p.every((r) => r.kind === 'region'));
  return cities.every((c) =>
    regions.every((g) => c.some((city) => g.some((r) => sameRegion(city, r)))),
  );
}

/**
 * One place: the one country all its known parts allow ("Atlanta, Georgia" is the US), every
 * country when it lists only countries and regions, and a lone country before its other readings.
 */
export function resolvePlace(text: string, cities?: CityReadings): Place {
  const parts = partsOf(text);
  const known = parts.map((p) => readingsOfPart(p, cities)).filter((r) => r.length > 0);
  if (known.length === 0) return { text, countries: null, possible: regionCountries(parts) };
  const common = [...new Set(known[0].map((r) => r.country))].filter((c) =>
    known.every((p) => p.some((r) => r.country === c)),
  );
  const agreed = common.length > 1 ? common.filter((c) => holdsCity(c, known)) : common;
  if (agreed.length === 1) return { text, countries: agreed, possible: agreed };
  const listed = parts.map(listedCountries);
  if (listed.every((codes) => codes !== null) && (parts.length === 1 || common.length === 0)) {
    const countries = [...new Set(listed.flatMap((codes) => codes ?? []))];
    return { text, countries, possible: countries };
  }
  // Disagreeing parts ("Tbilisi, Georgia, United States") bound it by everything they name.
  const possible = common.length > 0 ? common : [...new Set(known.flat().map((r) => r.country))];
  return { text, countries: null, possible };
}

/** A place that is only a region ("North America") lies somewhere in it; "Worldwide" is unbounded. */
function regionCountries(parts: string[]): string[] | null {
  const regions = parts.map((p) => resolveRegion(p));
  if (regions.length === 0 || regions.some((r) => r === null)) return null;
  return [...new Set(regions.flatMap((r) => [...r!.countries]))];
}

/** "United StatesAsheville" is two places: split a word where a lowercase meets a capital, unless it names one. */
const splitRunTogether = (text: string, cities?: CityReadings): string =>
  text.replace(/[\p{L}.-]+/gu, (word) =>
    /\p{Ll}\p{Lu}/u.test(word) && readingsOfName(word, cities).length === 0
      ? word.replace(/(\p{Ll})(?=\p{Lu}\p{Ll})/gu, '$1; ')
      : word,
  );

/** One entry per place the location lists; "Remote" alone lists none. */
export function resolvePlaces(location: string, cities?: CityReadings): Place[] {
  return splitRunTogether(location, cities)
    .split(PLACE_SEPARATOR)
    .filter((p) => /\p{L}/u.test(p.replace(FILLER, ' ')))
    .map((p) => resolvePlace(p, cities));
}

export type PlaceVerdict = 'allowed' | 'not-allowed' | 'uncertain';

/** The text names a settings entry as whole words: "Tbilisi" in "Tbilisi, GE", "india" not in "Indiana". */
export const namesEntry = (text: string, entry: string): boolean =>
  ` ${fold(text).replace(/[^\p{L}\p{N}]+/gu, ' ')} `.includes(` ${fold(entry)} `);

/**
 * Not allowed only when no reading of the place can be an allowed one: "Paris" (FR, US) is not
 * Georgia, while "EMEA" and a "Georgia" beside "United States" and "Tbilisi" may be.
 */
function placeVerdict(
  place: Place,
  allowed: readonly string[],
  cities?: CityReadings,
): PlaceVerdict {
  const countries = allowed.map(countryNamed).filter((c): c is string => c !== null);
  const towns = allowed.filter((entry) => countryNamed(entry) === null);
  if (place.countries?.some((c) => countries.includes(c))) return 'allowed';
  if (towns.some((town) => namesEntry(place.text, town))) return 'allowed';
  const isNamed = allowed.some((entry) => namesEntry(place.text, entry));
  // A country certain, but not the town: an allowed town in that country may still be the place.
  const townCountries = towns.flatMap((town) => readingsOfName(town, cities).map((r) => r.country));
  const mayBeAllowed = place.possible?.some(
    (c) => countries.includes(c) || townCountries.includes(c),
  );
  if (place.possible !== null && !mayBeAllowed) return 'not-allowed';
  return isNamed ? 'allowed' : 'uncertain';
}

/** Allowed if any place may be; not-allowed only when every place is certainly elsewhere. */
export function locationVerdict(
  location: string,
  allowed: readonly string[],
  cities?: CityReadings,
): PlaceVerdict {
  const verdicts = resolvePlaces(location, cities).map((p) => placeVerdict(p, allowed, cities));
  if (verdicts.includes('allowed')) return 'allowed';
  if (verdicts.length === 0 || verdicts.includes('uncertain')) return 'uncertain';
  return 'not-allowed';
}

/**
 * True when a posting attended in person is certainly outside `allowed`. `workTypes` are the ones
 * the settings accept: with remote among them, or none known, the place binds nothing.
 */
export function isLocationNotAllowed(
  location: string | null,
  workTypes: readonly WorkType[],
  allowed: readonly string[],
  cities?: CityReadings,
): boolean {
  if (allowed.length === 0) return false;
  if (workTypes.length === 0 || workTypes.includes('remote')) return false;
  if (!location) return false;
  return locationVerdict(location, allowed, cities) === 'not-allowed';
}
