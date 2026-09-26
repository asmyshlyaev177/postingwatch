/**
 * One verdict per site: the listing streak from site-health.json beside the
 * detail-parse counts, and the problems the thresholds below name.
 */
import { config } from '../config.js';
import { groupBySite, siteQuality, windowSignals } from './parse-quality.js';
import type { JobSignals, SiteParseQuality } from './parse-quality.js';
import { loadHealth } from './site-health.js';
import type { HealthState, SiteHealth } from './site-health.js';

export const SITE_PROBLEMS = [
  'no-job-links',
  'listing-stale',
  'pages-unloaded',
  'description-unparsed',
  'title-missing',
] as const;
export type SiteProblem = (typeof SITE_PROBLEMS)[number];

/** One bad page in two is noise; a share is read only past this many pages. */
const MIN_SAMPLE = 5;
// Bands measured 2026-09-23 (./CLAUDE.md): healthy sites sat at 0–4% unparsed
// and 0–15% title-missing, the broken handlers at 67% and 71%.
const MAX_UNLOADED_SHARE = 0.5;
const MAX_UNPARSED_SHARE = 0.25;
const MAX_TITLE_MISSING_SHARE = 0.5;
// A blocked or erroring run never counts toward the zero streak; a listing this
// far behind the newest working one is read as walled instead.
const LISTING_STALE_MS = 3 * 86_400_000;
const SAMPLES_PER_COUNT = 5;

export type SampleKind = 'unloaded' | 'unparsed' | 'titleMissing';

export interface SiteReport extends SiteParseQuality {
  /** The listing streak; null for a site the scraper never fetched, the extension's say. */
  listing: SiteHealth | null;
  problems: SiteProblem[];
  /** The first few postings behind each count, for the reader to open. */
  samples: Record<SampleKind, JobSignals[]>;
}

const past = (part: number, whole: number, max: number): boolean =>
  whole >= MIN_SAMPLE && part / whole > max;

function listingProblems(listing: SiteHealth | null, newestLinksAt: number): SiteProblem[] {
  if (!listing) return [];
  if (listing.zeroRuns >= config.siteHealthZeroRuns) return ['no-job-links'];
  const lastAt = Date.parse(listing.lastJobLinksAt ?? '');
  if (Number.isFinite(lastAt) && newestLinksAt - lastAt > LISTING_STALE_MS)
    return ['listing-stale'];
  return [];
}

function parseProblems(q: SiteParseQuality): SiteProblem[] {
  const problems: SiteProblem[] = [];
  const fetched = q.total - q.statusOnly;
  const loaded = q.unparsed + q.parsed;
  if (past(q.unloaded, fetched, MAX_UNLOADED_SHARE)) problems.push('pages-unloaded');
  if (past(q.unparsed, loaded, MAX_UNPARSED_SHARE)) problems.push('description-unparsed');
  if (past(q.titleMissing, q.judged, MAX_TITLE_MISSING_SHARE)) problems.push('title-missing');
  return problems;
}

const samplesOf = (rows: JobSignals[]): Record<SampleKind, JobSignals[]> => ({
  unloaded: rows.filter((r) => r.kind === 'unloaded').slice(0, SAMPLES_PER_COUNT),
  unparsed: rows.filter((r) => r.kind === 'unparsed').slice(0, SAMPLES_PER_COUNT),
  titleMissing: rows.filter((r) => r.titleInDescription === false).slice(0, SAMPLES_PER_COUNT),
});

/** When a listing anywhere last parsed a job link: the clock a stale one is read against. */
function newestLinksAt(health: HealthState): number {
  const times = Object.values(health)
    .map((h) => Date.parse(h.lastJobLinksAt ?? ''))
    .filter(Number.isFinite);
  return Math.max(0, ...times);
}

/** Problems first, then the busiest site, so the list reads top-down. */
const byUrgency = (a: SiteReport, b: SiteReport): number =>
  Number(b.problems.length > 0) - Number(a.problems.length > 0) ||
  b.total - a.total ||
  a.site.localeCompare(b.site);

/** Every site the window or the health file knows. */
export function siteReport(since: number, health: HealthState = loadHealth()): SiteReport[] {
  const bySite = groupBySite(windowSignals(since));
  const sites = new Set([...bySite.keys(), ...Object.keys(health)]);
  const newest = newestLinksAt(health);
  return [...sites]
    .map((site) => {
      const rows = bySite.get(site) ?? [];
      const quality = siteQuality(site, rows);
      const listing = health[site] ?? null;
      return {
        ...quality,
        listing,
        problems: [...listingProblems(listing, newest), ...parseProblems(quality)],
        samples: samplesOf(rows),
      };
    })
    .sort(byUrgency);
}
