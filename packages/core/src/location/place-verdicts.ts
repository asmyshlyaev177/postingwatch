// Reads the city list, so the extension never bundles this: it asks POST /api/places instead.
import { cityReadings } from './cities.js';
import { locationExclusion } from './excluded.js';
import type { ExclusionVerdict } from './excluded.js';
import { locationVerdict } from './place-resolve.js';
import type { CityReadings, PlaceVerdict } from './place-resolve.js';

export interface PlaceAnswer {
  place: string;
  allowed: PlaceVerdict;
  excluded: ExclusionVerdict;
}

/** How each place reads against the allowed and the excluded lists, the pair the extension's covers go by. */
export function placeVerdicts(
  places: readonly string[],
  allowedLocations: readonly string[],
  excludedLocations: readonly string[],
  cities: CityReadings = cityReadings,
): PlaceAnswer[] {
  return places.map((place) => ({
    place,
    allowed: locationVerdict(place, allowedLocations, cities),
    excluded: locationExclusion(place, excludedLocations, cities),
  }));
}
