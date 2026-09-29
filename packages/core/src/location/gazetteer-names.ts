// Kept out of country-resolve.ts, which the browser extension bundles: city-timezones
// is 1.9 MB of city data that every LinkedIn page would load.
import countries from 'i18n-iso-countries';
import enLocale from 'i18n-iso-countries/langs/en.json' with { type: 'json' };
import iso31662 from 'iso-3166-2';
import { cityMapping } from 'city-timezones';

countries.registerLocale(enLocale);

/** Cities below this are noise in a suggestion list; every tech hub clears it. */
const MIN_CITY_POPULATION = 100_000;

/** Countries, subdivisions and sizeable cities, for the settings autocomplete.
 *  `alias`: a posting says "Russia", never ISO's "Russian Federation". */
export function gazetteerNames(): string[] {
  const names = new Set<string>(Object.values(countries.getNames('en', { select: 'alias' })));
  for (const country of Object.values(iso31662.data) as Array<{
    sub?: Record<string, { name?: string }>;
  }>) {
    for (const sub of Object.values(country.sub ?? {})) {
      if (sub.name) names.add(sub.name);
    }
  }
  for (const city of cityMapping) {
    if ((city.pop ?? 0) >= MIN_CITY_POPULATION) names.add(city.city);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}
