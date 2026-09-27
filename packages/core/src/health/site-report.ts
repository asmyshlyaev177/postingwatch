/**
 * One verdict per site: the listing streak from site-health.json beside the
 * detail-parse counts, and the problems the thresholds below name.
 */
import { config } from '../config.js';
import { groupBySite, siteQuality, windowSignals } from './parse-quality.js';
import type { JobSignals, SiteParseQuality } from './parse-quality.js';
import { loadHealth } from './site-health.js';
import type { HealthState, SiteHealth, WallKind } from './site-health.js';
import { SITE_PROBLEMS } from './site-problems.js';
import type { SiteProblem } from './site-problems.js';

/** One bad page in two is noise; a share is read only past this many pages. */
const MIN_SAMPLE = 5;
// Healthy sites measured 0–4% unparsed, 0–12% unloaded and 0–15% title-missing (2026-09-23,
// ./CLAUDE.md), broken ones 67–74%; at 30% a handler failing a third of its pages warns too.
const MAX_UNLOADED_SHARE = 0.3;
const MAX_UNPARSED_SHARE = 0.25;
const MAX_TITLE_MISSING_SHARE = 0.3;
// A blocked or erroring run never counts toward the zero streak; a listing this
// far behind the newest working one is read as walled instead.
const LISTING_STALE_MS = 3 * 86_400_000;
const SAMPLES_PER_COUNT = 5;

const WALL_PROBLEM: Record<WallKind, SiteProblem> = {
  auth: SITE_PROBLEMS.authWall,
  bot: SITE_PROBLEMS.botWall,
};

export type SampleKind = 'unloaded' | 'unparsed' | 'titleMissing';

export interface SiteReport extends SiteParseQuality {
  /** The listing streak; null for a site the scraper never fetched, the extension's say. */
  listing: SiteHealth | null;
  problems: SiteProblem[];
  /** The share of bad pages each parse problem was read on; a listing problem has none. */
  shares: Partial<Record<SiteProblem, number>>;
  /** The first few postings behind each count, for the reader to open. */
  samples: Record<SampleKind, JobSignals[]>;
}

function shareOver(part: number, whole: number, max: number): number | null {
  if (whole < MIN_SAMPLE) return null;
  const share = part / whole;
  return share > max ? share : null;
}

function listingProblems(listing: SiteHealth | null, newestLinksAt: number): SiteProblem[] {
  if (!listing) return [];
  // The wall is the listing's state now; the streak and staleness it froze are older news.
  if (listing.wall) return [WALL_PROBLEM[listing.wall.kind]];
  if (listing.zeroRuns >= config.siteHealthZeroRuns) return [SITE_PROBLEMS.noJobLinks];
  const lastAt = Date.parse(listing.lastJobLinksAt ?? '');
  if (Number.isFinite(lastAt) && newestLinksAt - lastAt > LISTING_STALE_MS)
    return [SITE_PROBLEMS.listingStale];
  return [];
}

function parseProblems(q: SiteParseQuality): Array<[SiteProblem, number]> {
  const fetched = q.total - q.statusOnly;
  const loaded = q.unparsed + q.parsed;
  const checks: Array<[SiteProblem, number | null]> = [
    [SITE_PROBLEMS.pagesUnloaded, shareOver(q.unloaded, fetched, MAX_UNLOADED_SHARE)],
    [SITE_PROBLEMS.descriptionUnparsed, shareOver(q.unparsed, loaded, MAX_UNPARSED_SHARE)],
    [SITE_PROBLEMS.titleMissing, shareOver(q.titleMissing, q.judged, MAX_TITLE_MISSING_SHARE)],
  ];
  return checks.filter((check): check is [SiteProblem, number] => check[1] !== null);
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
      const parsing = parseProblems(quality);
      return {
        ...quality,
        listing,
        problems: [...listingProblems(listing, newest), ...parsing.map(([problem]) => problem)],
        shares: Object.fromEntries(parsing),
        samples: samplesOf(rows),
      };
    })
    .sort(byUrgency);
}
