/**
 * The country a location names, only when every part naming a place agrees; else the LLM reads
 * the posting. The browser extension bundles this and passes no city list.
 */
import {
  countryCoded,
  countryNamed,
  fold,
  placeAliasCountry,
  subdivisionsCoded,
  subdivisionsNamed,
} from './gazetteer.js';
import { resolveRegion } from './regions.js';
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
  /** Names only regions ("South Asia", "EMEA"), no one country of them. */
  isRegion: boolean;
}

// Words that name no place: "Remote - US", "London Area", "Hiring Remotely in USA", "Worldwide".
// Letter lookarounds, not \b: JS reads "ş" as a word boundary, which cut "in" out of "Chişinău".
const FILLER =
  /(?<![\p{L}\p{N}])(?:remote(?:ly)?|hiring|hybrid|on ?site|office|work from home|anywhere(?: in the world)?|worldwide|world[- ]wide|global(?:ly)?|any location|within location|greater|metropolitan|metropolitana|metro|area|region|regi[oó]n|division|e regi[aã]o|location_on)(?![\p{L}\p{N}])/giu;
// Lowercase only: "IN" is India.
const IN_WORD = /(?<![\p{L}\p{N}])in(?![\p{L}\p{N}])/gu;
const PLACE_SEPARATOR = /\s*(?:;|\||\s\/\s|\n|\s+or\s+)\s*/u;
const PART_SEPARATOR = /\s*(?:,|\s[-–]\s|[()•:])\s*/u;
const MIN_WORD_CHARS = 4;
// "East Midlands" is not Cameroon's East region: alone, a compass word names no place.
const COMPASS_WORDS = new Set(['north', 'south', 'east', 'west', 'central']);

const countryOf = (name: string): string | null => countryNamed(name) ?? countryCoded(name);

const isRegionWide = (name: string): boolean => resolveRegion(name) !== null;

function readingsOfName(name: string, cities?: CityReadings): Reading[] {
  const country = countryOf(name) ?? placeAliasCountry(name);
  // "Asia" is an old name of small towns and "APAC" a district of Uganda; as a part, each is a region.
  if (!country && isRegionWide(name)) return [];
  const readings: Reading[] = country ? [{ country, kind: 'country' }] : [];
  for (const sub of [...subdivisionsNamed(name), ...subdivisionsCoded(name)]) {
    readings.push({ country: sub.country, kind: 'region', region: sub.name, regionCode: sub.code });
  }
  return [...readings, ...(cities?.(name) ?? [])];
}

const isSearchableWord = (word: string): boolean =>
  !COMPASS_WORDS.has(fold(word)) && (word.length >= MIN_WORD_CHARS || countryCoded(word) !== null);

/** Runs of three words, then two, then one, short of the whole part; a lone word must be searchable. */
const wordRuns = (words: string[]): string[] =>
  [3, 2, 1]
    .filter((n) => n < words.length)
    .flatMap((n) => words.slice(n - 1).map((_, i) => words.slice(i, i + n).join(' ')))
    .filter((run) => run.includes(' ') || isSearchableWord(run));

/** "Pune Division" is Pune: failing the whole part, its longest known run of words. */
function readingsOfPart(part: string, cities?: CityReadings): Reading[] {
  const whole = readingsOfName(part, cities);
  if (whole.length > 0 || isRegionWide(part)) return whole;
  for (const run of wordRuns(part.split(' '))) {
    const found = readingsOfName(run, cities);
    if (found.length > 0) return found;
  }
  return whole;
}

const hasLetter = (p: string): boolean => /\p{L}/u.test(p);

const partsOf = (text: string): string[] =>
  text
    .replace(FILLER, ' ')
    .replace(IN_WORD, ' ')
    .split(PART_SEPARATOR)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(hasLetter);

const JOINED_CITIES = /(?<=\p{L})[-–](?=\p{L})/u;

/**
 * LinkedIn names a metro by its cities joined with a bare hyphen ("Utica-Rome Area"): failing the
 * whole, each city is a part. Whole first, because "Stratford-upon-Avon" is one town.
 */
const metroParts = (part: string, cities?: CityReadings): string[] =>
  JOINED_CITIES.test(part) && readingsOfPart(part, cities).length === 0
    ? part.split(JOINED_CITIES).filter(hasLetter)
    : [part];

/** A part a list names: a country, or every country of a region ("Europe, South Africa, UK"). */
function listedCountries(part: string): string[] | null {
  const country = countryOf(part);
  if (country) return [country];
  const region = resolveRegion(part);
  return region ? [...region.countries] : null;
}

const isSameRegion = (city: Reading, region: Reading): boolean =>
  (!!city.regionCode && city.regionCode === region.regionCode) ||
  (!!city.region && fold(city.region) === fold(region.region ?? ''));

/** Country plus city: a region part, there only as a region, must hold one of the city's namesakes. */
function isCityInRegion(country: string, parts: Reading[][]): boolean {
  const inCountry = parts.map((p) => p.filter((r) => r.country === country));
  const cities = inCountry.filter((p) => p.some((r) => r.kind === 'city'));
  const regions = inCountry.filter((p) => p.every((r) => r.kind === 'region'));
  return cities.every((c) =>
    regions.every((g) => c.some((city) => g.some((r) => isSameRegion(city, r)))),
  );
}

/**
 * One place: the one country all its known parts allow ("Atlanta, Georgia" is the US), every
 * country when it lists only countries and regions, and a lone country before its other readings.
 */
export function resolvePlace(text: string, cities?: CityReadings): Place {
  const parts = partsOf(text).flatMap((p) => metroParts(p, cities));
  const known = parts.map((p) => readingsOfPart(p, cities)).filter((r) => r.length > 0);
  if (known.length === 0) {
    const isRegion = parts.length > 0 && parts.every(isRegionWide);
    return { text, countries: null, possible: regionCountries(parts), isRegion };
  }
  const common = [...new Set(known[0].map((r) => r.country))].filter((c) =>
    known.every((p) => p.some((r) => r.country === c)),
  );
  const agreed = common.length > 1 ? common.filter((c) => isCityInRegion(c, known)) : common;
  if (agreed.length === 1) return { text, countries: agreed, possible: agreed, isRegion: false };
  const listed = parts.map(listedCountries);
  if (listed.every((codes) => codes !== null) && (parts.length === 1 || common.length === 0)) {
    const countries = [...new Set(listed.flatMap((codes) => codes ?? []))];
    return { text, countries, possible: countries, isRegion: false };
  }
  // Disagreeing parts ("Tbilisi, Georgia, United States") bound it by everything they name.
  const possible = common.length > 0 ? common : [...new Set(known.flat().map((r) => r.country))];
  return { text, countries: null, possible, isRegion: false };
}

/** A place that is only a region ("North America") lies somewhere in it. */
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
  // PLACE_SEPARATOR backtracks in cubic time over a run of spaces: 5 s for 3,000 of them.
  return splitRunTogether(location.replace(/[^\S\n]+/g, ' '), cities)
    .split(PLACE_SEPARATOR)
    .filter((p) => /\p{L}/u.test(p.replace(FILLER, ' ')))
    .map((p) => resolvePlace(p, cities));
}

export type PlaceVerdict = 'allowed' | 'not-allowed' | 'uncertain';

/** The text names a settings entry as whole words: "Tbilisi" in "Tbilisi, GE", "india" not in "Indiana". */
export const hasWholeWords = (text: string, entry: string): boolean =>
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
  if (towns.some((town) => hasWholeWords(place.text, town))) return 'allowed';
  const isNamed = allowed.some((entry) => hasWholeWords(place.text, entry));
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
 * Whether the allowed places bind a posting the settings take with these work types: with remote
 * among them, none known, or an empty list, nothing binds it.
 */
export const isBoundByPlace = (
  workTypes: readonly WorkType[],
  allowed: readonly string[],
): boolean => allowed.length > 0 && workTypes.length > 0 && !workTypes.includes('remote');

/** True when a posting the allowed places bind is certainly outside them; `workTypes` as accepted. */
export function isLocationNotAllowed(
  location: string | null,
  workTypes: readonly WorkType[],
  allowed: readonly string[],
  cities?: CityReadings,
): boolean {
  if (!location || !isBoundByPlace(workTypes, allowed)) return false;
  return locationVerdict(location, allowed, cities) === 'not-allowed';
}
