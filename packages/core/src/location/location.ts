import { config } from '../config.js';
import { log } from '../debug.js';
import { acceptedWorkTypes } from '../utils.js';
import { cityReadings } from './cities.js';
import { isLocationNotAllowed, locationVerdict } from './place-resolve.js';
import { getExcludedCountryCodes, locationExclusion } from './excluded.js';
import type { ExclusionVerdict } from './excluded.js';
import type { WorkType } from '../types.js';

/** The excluded ISO-3166-1 alpha-2 country codes for the current config, each to its entry. */
export function excludedCountryCodes(): ReadonlyMap<string, string> {
  return getExcludedCountryCodes(config.excludedLocations);
}

/** True when `code` (ISO2) is one of the excluded countries. */
export function countryExcluded(code: string | null): boolean {
  return !!code && excludedCountryCodes().has(code);
}

/** A null or empty location is never excluded: unknown is fine, and an uncertain one is the model's. */
export function placeExclusion(location: string | null): ExclusionVerdict {
  if (!location) return 'not-excluded';
  const verdict = locationExclusion(location, config.excludedLocations, cityReadings);
  if (verdict === 'excluded') log(`[location]   skipping (location="${location}" excluded)`);
  return verdict;
}

/**
 * Binds only a posting the settings take in person, never one that may be remote. Only a
 * place certainly outside the allowed list is rejected; a null, empty or uncertain one is the LLM's.
 */
export function locationNotAllowed(
  location: string | null,
  workTypes: readonly WorkType[],
): boolean {
  const notAllowed = isLocationNotAllowed(
    location,
    acceptedWorkTypes(workTypes, config.workTypes),
    config.allowedLocations,
    cityReadings,
  );
  if (notAllowed) log(`[location]   skipping (location="${location}" not in allowedLocations)`);
  return notAllowed;
}

const IN_PERSON: readonly WorkType[] = ['hybrid', 'on-site'];

/** In-person time is fine when the settings take it and either the board lists only in-person
 *  arrangements (the place gate bound those) or the place is allowed; a remote label vouches for nothing. */
export function isInPersonAccepted(
  location: string | undefined,
  workTypes: readonly WorkType[],
): boolean {
  const accepted = acceptedWorkTypes(IN_PERSON, config.workTypes);
  if (accepted.length === 0) return false;
  const listsInPersonOnly =
    workTypes.length > 0 && workTypes.every((type) => accepted.includes(type));
  if (listsInPersonOnly) return true;
  return (
    !!location && locationVerdict(location, config.allowedLocations, cityReadings) === 'allowed'
  );
}
