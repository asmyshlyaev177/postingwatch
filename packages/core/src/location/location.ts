import { config } from '../config.js';
import { log } from '../debug.js';
import { isLocationNotAllowed } from '../utils.js';
import { getExcludedCountryCodes, matchesExcludedLocation } from './excluded.js';
import type { WorkType } from '../types.js';

/** The excluded ISO-3166-1 alpha-2 country codes for the current config, each to its entry. */
export function excludedCountryCodes(): ReadonlyMap<string, string> {
  return getExcludedCountryCodes(config.excludedLocations);
}

/** True when `code` (ISO2) is one of the excluded countries. */
export function countryExcluded(code: string | null): boolean {
  return !!code && excludedCountryCodes().has(code);
}

/** A null or empty location is never excluded — unknown is fine; what won't resolve goes to the LLM. */
export function locationExcluded(location: string | null): boolean {
  const entry = matchesExcludedLocation(location, config.excludedLocations);
  if (entry) log(`[location]   skipping (location="${location}" matched "${entry}")`);
  return entry !== null;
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
