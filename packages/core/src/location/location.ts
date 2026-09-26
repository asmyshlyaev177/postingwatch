import { config } from '../config.js';
import { log } from '../debug.js';
import { escapeRegExp, isLocationNotAllowed } from '../utils.js';
import { resolveLocationCountries, toCountryCode } from './country-resolve.js';
import type { WorkType } from '../types.js';

// Cached against the array identity: a rebuilt config replaces
// config.excludedLocations wholesale, so a changed reference busts it.
let _excludedCodesCache: { ref: string[]; codes: Set<string> } | null = null;

/** The set of excluded ISO-3166-1 alpha-2 country codes for the current config. */
export function excludedCountryCodes(): Set<string> {
  if (_excludedCodesCache?.ref === config.excludedLocations) return _excludedCodesCache.codes;
  const codes = new Set<string>();
  for (const needle of config.excludedLocations) {
    const c = toCountryCode(needle);
    if (c) codes.add(c);
  }
  _excludedCodesCache = { ref: config.excludedLocations, codes };
  return codes;
}

/** True when `code` (ISO2) is one of the excluded countries. */
export function countryExcluded(code: string | null): boolean {
  return !!code && excludedCountryCodes().has(code);
}

/**
 * A null or empty location is never excluded — unknown is fine.
 *
 * A literal word-boundary match for city needles, then country resolution to
 * ISO2. ANY excluded country excludes; what won't resolve goes to the LLM.
 */
export function locationExcluded(location: string | null): boolean {
  if (!location) return false;
  if (config.excludedLocations.length === 0) return false;
  const lc = location.toLowerCase();
  for (const needle of config.excludedLocations) {
    // Word-boundary match to avoid matching "Indiana" when excluding "india".
    const re = new RegExp(`\\b${escapeRegExp(needle)}\\b`, 'i');
    if (re.test(lc)) {
      log(`[location]   skipping (location="${location}" matched "${needle}")`);
      return true;
    }
  }
  const excluded = excludedCountryCodes();
  if (excluded.size > 0) {
    for (const code of resolveLocationCountries(location)) {
      if (excluded.has(code)) {
        log(`[location]   skipping (location="${location}" → excluded country ${code})`);
        return true;
      }
    }
  }
  return false;
}

/**
 * Hybrid and on-site only; remote jobs skip this. A null or empty location is
 * never rejected.
 */
export function locationNotAllowed(location: string | null, workType: WorkType | null): boolean {
  const notAllowed = isLocationNotAllowed(location, workType, config.allowedLocations);
  if (notAllowed) log(`[location]   skipping (location="${location}" not in allowedLocations)`);
  return notAllowed;
}
