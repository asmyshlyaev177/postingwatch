// No config or log import: the browser extension bundles this module to cover
// LinkedIn's cards by the rule the classifier drops postings by.
import { countryCoded, countryNamed } from './gazetteer.js';
import { hasWholeWords, resolvePlaces } from './place-resolve.js';
import type { CityReadings, Place } from './place-resolve.js';

export type ExclusionVerdict = 'excluded' | 'not-excluded' | 'uncertain';

/** A country entry ("india", "usa", "ind"); a city or region entry is matched by name instead. */
export const countryOfEntry = (entry: string): string | null =>
  countryNamed(entry) ?? countryCoded(entry.trim().toUpperCase());

// Keyed by the list itself: a rebuilt config replaces config.excludedLocations
// wholesale, and the extension reads a new list with each settings change.
const countryCodesByList = new WeakMap<readonly string[], ReadonlyMap<string, string>>();

/** Each ISO-3166-1 alpha-2 country the list names, to the entry naming it. A city names none. */
export function getExcludedCountryCodes(excluded: readonly string[]): ReadonlyMap<string, string> {
  const cached = countryCodesByList.get(excluded);
  if (cached) return cached;
  const codes = new Map<string, string>();
  for (const entry of excluded) {
    const code = countryOfEntry(entry);
    if (code && !codes.has(code)) codes.set(code, entry);
  }
  countryCodesByList.set(excluded, codes);
  return codes;
}

function placeExclusion(
  place: Place,
  countries: ReadonlyMap<string, string>,
  towns: readonly string[],
): ExclusionVerdict {
  if (towns.some((town) => hasWholeWords(place.text, town))) return 'excluded';
  // A region may hire outside the list; the model judges where a remote posting hires.
  if (place.isRegion) return 'not-excluded';
  if (place.possible === null) return 'uncertain';
  if (place.possible.every((code) => countries.has(code))) return 'excluded';
  // Certain of a country off the list, or no reading of it on the list at all.
  const mayBeExcluded = place.possible.some((code) => countries.has(code));
  return place.countries !== null || !mayBeExcluded ? 'not-excluded' : 'uncertain';
}

/**
 * Excluded only when every listed place is certainly in an excluded country or names an excluded
 * town ("Poland - Romania - Ukraine" hires in Poland); "Kochi" (India or Japan) is the model's.
 */
export function locationExclusion(
  location: string,
  excluded: readonly string[],
  cities?: CityReadings,
): ExclusionVerdict {
  if (excluded.length === 0) return 'not-excluded';
  const countries = getExcludedCountryCodes(excluded);
  const towns = excluded.filter((entry) => countryOfEntry(entry) === null);
  const verdicts = resolvePlaces(location, cities).map((p) => placeExclusion(p, countries, towns));
  if (verdicts.length === 0 || verdicts.includes('not-excluded')) return 'not-excluded';
  return verdicts.includes('uncertain') ? 'uncertain' : 'excluded';
}
