// Server only: 34,000 cities read from disk, too big for the extension bundle.
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../paths.js';
import { fold } from './gazetteer.js';
import type { CityReadings, Reading } from './place-resolve.js';

// Not under a data/ folder: .gitignore keeps every one of those out of the repo. From the repo root
// rather than this module's folder, which is dist/ once bundled.
const DATA = path.join(repoRoot, 'packages', 'core', 'src', 'location', 'cities.tsv');

let readingsByName: Map<string, Reading[]> | null = null;

/** Each city name, alternate name and region name, to every city or region it can be. */
function load(): Map<string, Reading[]> {
  const byName = new Map<string, Reading[]>();
  const add = (name: string, reading: Reading): void => {
    const key = fold(name);
    const readings = byName.get(key);
    if (readings) readings.push(reading);
    else if (key) byName.set(key, [reading]);
  };
  const regions = new Set<string>();
  for (const line of fs.readFileSync(DATA, 'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [name, country, region, regionCode, , alternates] = line.split('\t');
    const city: Reading = { country, kind: 'city', region, regionCode };
    for (const n of [name, ...(alternates ? alternates.split('|') : [])]) add(n, city);
    if (region && !regions.has(`${country} ${region}`)) {
      regions.add(`${country} ${region}`);
      add(region, { country, kind: 'region', region, regionCode });
    }
  }
  return byName;
}

/** GeoNames cities of 15,000 people or more, CC BY 4.0; `scripts/build-cities.ts` refreshes them. */
export const cityReadings: CityReadings = (name) =>
  (readingsByName ??= load()).get(fold(name)) ?? [];
