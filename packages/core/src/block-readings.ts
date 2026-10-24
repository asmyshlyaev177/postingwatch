// Pure: the API attaches these to a job's page, so the dashboard shows what Block would add and
// Unblock remove without its own copy of the matchers or the city list.
import { countryOfEntry, locationExclusion } from './location/excluded.js';
import { countryNamed, countryNameOf } from './location/gazetteer.js';
import { hasWholeWords, resolvePlaces } from './location/place-resolve.js';
import type { CityReadings, Place } from './location/place-resolve.js';
import type { BlockListKey, Settings } from './settings-schema.js';
import { matchesBlacklistedUrl } from './url.js';
import { matchesBlacklistedCompany } from './utils.js';

export interface BlockReading {
  /** What Block adds. */
  entry: string;
  /** The entries whose removal unblocks it; empty when not blocked. */
  blockedBy: string[];
}

export interface PlaceReading extends BlockReading {
  text: string;
}

export interface JobBlockReadings {
  company: BlockReading | null;
  website: BlockReading | null;
  places: PlaceReading[];
}

export type BlockLists = Pick<Settings, BlockListKey>;

export interface BlockableJob {
  url: string;
  company: string | null;
  locations: string[] | null;
  facts: { location?: string };
}

function readCompany(company: string, list: string[]): BlockReading {
  const blockedBy = list.filter((e) => matchesBlacklistedCompany(company, [e]) !== null);
  return { entry: company, blockedBy };
}

function readWebsite(url: string, list: string[]): BlockReading | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
  const blockedBy = list.filter((e) => matchesBlacklistedUrl(url, [e]) !== null);
  return { entry: host, blockedBy };
}

/** A country by the name before its comma ("Moldova, Republic of"), unless that name reads as
 *  another country ("Virgin Islands" is VI, not VG): then by its code. */
function getCountryEntry(code: string): string {
  const short = (countryNameOf(code) ?? code).split(',')[0]!.trim();
  return countryNamed(short) === code ? short : code;
}

function getPlaceEntry(place: Place): string {
  if (place.countries?.length === 1) return getCountryEntry(place.countries[0]!);
  return place.text.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Every entry covering the place, so removing them all leaves it not excluded. */
function findPlaceBlockers(place: Place, list: string[], cities: CityReadings): string[] {
  if (locationExclusion(place.text, list, cities) !== 'excluded') return [];
  return list.filter((e) => {
    const code = countryOfEntry(e);
    return code === null ? hasWholeWords(place.text, e) : (place.possible?.includes(code) ?? false);
  });
}

const isNamingPlace = (place: Place): boolean => place.possible !== null || place.isRegion;

function readPlaces(job: BlockableJob, list: string[], cities: CityReadings): PlaceReading[] {
  // The classifier's places for a geo job beat a board's "2 Locations".
  const texts = job.locations ?? resolvePlaces(job.facts.location ?? '', cities).map((p) => p.text);
  const places = texts.flatMap((text) => resolvePlaces(text, cities)).filter(isNamingPlace);
  const byEntry = new Map<string, PlaceReading>();
  for (const place of places) {
    const entry = getPlaceEntry(place);
    if (byEntry.has(entry)) continue;
    byEntry.set(entry, {
      text: place.text,
      entry,
      blockedBy: findPlaceBlockers(place, list, cities),
    });
  }
  return [...byEntry.values()];
}

/** How each block list reads the job: what Block adds, and what Unblock must remove. */
export function readJobBlocks(
  job: BlockableJob,
  lists: BlockLists,
  cities: CityReadings,
): JobBlockReadings {
  return {
    company: job.company ? readCompany(job.company, lists.blacklistedCompanies) : null,
    website: readWebsite(job.url, lists.blacklistedUrls),
    places: readPlaces(job, lists.excludedLocations, cities),
  };
}

const fold = (entry: string): string => entry.toLowerCase();

/** The list after an Unblock's removals and a Block's additions; every list matches without case,
 *  so an entry differing only in case is already there. */
export function editBlockList(list: string[], add: string[], remove: string[]): string[] {
  const removed = new Set(remove.map(fold));
  const kept = list.filter((entry) => !removed.has(fold(entry)));
  const present = new Set(kept.map(fold));
  const isNew = (entry: string, index: number) =>
    !present.has(fold(entry)) && add.findIndex((e) => fold(e) === fold(entry)) === index;
  return [...kept, ...add.filter(isNew)];
}
