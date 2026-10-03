/**
 * Scoring for the IS_REMOTE_PROMPT verdict — both halves of "can I actually
 * take this job?":
 *
 *   1. isRemote — no in-person attendance required after hire.
 *   2. geoOk    — the posting will hire someone in this applicant's country.
 *
 * One LLM call, because they are one question in practice: "Remote — US only" is
 * fully remote and still unreachable from Tbilisi.
 *
 * Same facts/policy split as relevance-score.ts — the prompt reports a scope
 * label and the places named, the policy below decides.
 *
 * Reachable when advertised worldwide, when it names an allowed location or a
 * region covering one, or when it names enough places. No geography = KEPT.
 *
 * A `geoOk: false` job is NOT dropped — it is withheld from email/Telegram and
 * shown in the dashboard under a "geo" badge (see scraper.ts).
 */
import { config } from './config.js';
import { resolveLocationCountries, toCountryCode } from './location/country-resolve.js';
import { resolveRegion, isWorldwideRegion, hasGlobalHiringClaim } from './location/regions.js';
import { cityReadings } from './location/cities.js';
import { locationVerdict } from './location/place-resolve.js';

/** What the posting says about where an applicant may live. */
export type RemoteScopeKind = 'worldwide' | 'limited' | 'unspecified';

// An alias, not an interface, so it satisfies classify()'s Record<string,
// unknown> constraint — interfaces get no implicit index signature.
export type RemoteVerdict = {
  /** False = in-person attendance after hire, dropped outright. */
  isRemote: boolean;
  /** False = withheld from notifications, kept in the dashboard. */
  geoOk: boolean;
  kind: RemoteScopeKind;
  /** Normalised and deduped. */
  locations: string[];
  /** For the logs and the dashboard badge. */
  reason: string;
  /**
   * The model's own answer reaches this applicant: worldwide, or a place that does. Silence and
   * the body's "work from anywhere" override confirm nothing, so a board's excluded place stands.
   */
  modelReaches: boolean;
};

function normKind(raw: unknown): RemoteScopeKind {
  const s = String(raw ?? '')
    .toLowerCase()
    .trim();
  if (/world|global|anywhere|any country/.test(s)) return 'worldwide';
  if (/limit|restrict|specific|country|region|list/.test(s)) return 'limited';
  return 'unspecified';
}

// Placeholders a model reaches for instead of an empty array. Treating one as a
// place name would invent a restriction out of nothing.
const NON_PLACES = new Set([
  'null',
  'none',
  'nil',
  'na',
  'n/a',
  'undefined',
  'unspecified',
  'unknown',
  'any',
  'not specified',
  'not stated',
  '-',
  '',
]);

/**
 * Usually a string; the model sometimes wraps it ({"country": "France"}). Anything
 * else yields '', since stringifying it would turn "[object Object]" into a place.
 */
function itemText(item: unknown): string {
  if (typeof item === 'string') return item;
  if (item && typeof item === 'object') {
    const o = item as Record<string, unknown>;
    for (const key of ['name', 'country', 'region', 'location', 'place']) {
      if (typeof o[key] === 'string') return o[key];
    }
  }
  return '';
}

/** Deduped on a case/punctuation-insensitive key, first spelling wins. */
function normLocations(raw: unknown): string[] {
  // Check a bare string whole before splitting on "/" — "N/A" is a placeholder,
  // not two places.
  if (typeof raw === 'string' && NON_PLACES.has(raw.trim().toLowerCase())) return [];
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/\s*[,;/]\s*/) : [];
  const out: string[] = [];
  const keys = new Set<string>();
  for (const item of items) {
    const s = itemText(item).replace(/\s+/g, ' ').trim();
    // Shortest real place is a 2-letter country code; longest is nowhere near 80.
    if (s.length < 2 || s.length > 80 || NON_PLACES.has(s.toLowerCase())) continue;
    const key = s.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (!key || keys.has(key)) continue;
    keys.add(key);
    out.push(s);
  }
  return out;
}

/** A place the model named that may be an allowed one: "Atlanta, Georgia" is not, "Georgia" is. */
export const matchesAllowedLocation = (location: string, allowed: string[]): boolean =>
  locationVerdict(location, allowed, cityReadings) === 'allowed';

/**
 * City needles count: "Tbilisi" is an ISO-3166-2 subdivision, so the gazetteer
 * maps it to GE, which is what lets a region cover a city-only config.
 */
function allowedCountryCodes(allowed: string[]): Set<string> {
  const out = new Set<string>();
  for (const needle of allowed) {
    const direct = toCountryCode(needle);
    if (direct) {
      out.add(direct);
      continue;
    }
    for (const c of resolveLocationCountries(needle)) out.add(c);
  }
  return out;
}

/**
 * Why one named place is reachable, or null. A region is not one place, so one
 * COVERING an allowed location reaches on its own; others count as one place.
 */
function reachableVia(loc: string, allowed: string[], allowedCodes: Set<string>): string | null {
  if (matchesAllowedLocation(loc, allowed)) return `allowed[${loc}]`;
  if (isWorldwideRegion(loc)) return `worldwide[${loc}]`;
  const region = resolveRegion(loc);
  if (region) {
    for (const code of allowedCodes) {
      if (region.countries.has(code)) return `region[${region.name}⊇${code}]`;
    }
  }
  return null;
}

/**
 * The geo half of the verdict. Exported for the bench and unit tests.
 *
 * `body` is consulted for one thing: an unqualified "work from anywhere", which
 * small models shrink to whatever country the hours or headquarters line names.
 */
function scoreGeoScope(
  kind: RemoteScopeKind,
  locations: string[],
  body = '',
  allowed: string[] = config.allowedLocations,
  minLocations: number = config.remoteScopeMinLocations,
): { geoOk: boolean; kind: RemoteScopeKind; reason: string } {
  if (kind === 'worldwide') return { geoOk: true, kind, reason: 'worldwide' };
  if (body && hasGlobalHiringClaim(body)) {
    return { geoOk: true, kind: 'worldwide', reason: 'worldwide[body]' };
  }

  const allowedCodes = allowedCountryCodes(allowed);
  for (const loc of locations) {
    const why = reachableVia(loc, allowed, allowedCodes);
    if (why) return { geoOk: true, kind, reason: why };
  }

  // A "limited" verdict that names nothing is no better evidence than silence.
  if (locations.length === 0) return { geoOk: true, kind: 'unspecified', reason: 'unspecified' };

  if (locations.length >= minLocations) {
    return { geoOk: true, kind, reason: `multi[${locations.length}]` };
  }

  return { geoOk: false, kind: 'limited', reason: `geo[${locations.join(', ')}]` };
}

/**
 * Scores {isRemote, hiringScope, locations} against the `body` the model saw. An
 * old `{"isRemote": bool}` prompt scores as `unspecified`, which passes.
 */
export function scoreRemote(
  parsed: Record<string, unknown>,
  body = '',
  allowed: string[] = config.allowedLocations,
  minLocations: number = config.remoteScopeMinLocations,
): RemoteVerdict {
  const isRemote =
    parsed.isRemote === true || String(parsed.isRemote).toLowerCase().trim() === 'true';
  const locations = normLocations(parsed.locations);
  const kind = normKind(parsed.hiringScope ?? parsed.scope);
  const geo = scoreGeoScope(kind, locations, body, allowed, minLocations);
  const own = scoreGeoScope(kind, locations, '', allowed, minLocations);
  return {
    isRemote,
    geoOk: geo.geoOk,
    kind: geo.kind,
    locations,
    reason: isRemote ? geo.reason : 'onsite',
    modelReaches: own.geoOk && (own.kind === 'worldwide' || locations.length > 0),
  };
}
