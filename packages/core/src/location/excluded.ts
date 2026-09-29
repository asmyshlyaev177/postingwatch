// No config or log import: the browser extension bundles this module to cover
// LinkedIn's cards by the rule the classifier drops postings by.
import { escapeRegExp } from '../utils.js';
import { resolveLocationCountries, toCountryCode } from './country-resolve.js';

// Keyed by the list itself: a rebuilt config replaces config.excludedLocations
// wholesale, and the extension reads a new list with each settings change.
const countryCodesByList = new WeakMap<readonly string[], ReadonlyMap<string, string>>();

/** Each ISO-3166-1 alpha-2 country the list names, to the entry naming it. A city names none. */
export function getExcludedCountryCodes(excluded: readonly string[]): ReadonlyMap<string, string> {
  const cached = countryCodesByList.get(excluded);
  if (cached) return cached;
  const codes = new Map<string, string>();
  for (const entry of excluded) {
    const code = toCountryCode(entry);
    if (code && !codes.has(code)) codes.set(code, entry);
  }
  countryCodesByList.set(excluded, codes);
  return codes;
}

/**
 * The entry `location` falls under: one it names as a whole word ("india" spares
 * "Indiana"), else one naming a country it resolves to. Null for an unknown place.
 */
export function matchesExcludedLocation(
  location: string | null,
  excluded: readonly string[],
): string | null {
  if (!location || excluded.length === 0) return null;
  const lc = location.toLowerCase();
  const named = excluded.find((entry) => new RegExp(`\\b${escapeRegExp(entry)}\\b`, 'i').test(lc));
  if (named) return named;
  const codes = getExcludedCountryCodes(excluded);
  if (codes.size === 0) return null;
  for (const code of resolveLocationCountries(location)) {
    const entry = codes.get(code);
    if (entry) return entry;
  }
  return null;
}
