import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

/**
 * Whether each site still parses job links. A handler breaks silently on a markup
 * change: the fetch succeeds, the page loads, `parseListPageLinks` returns [].
 *
 * No healthy site went two consecutive runs without a job link in the logs,
 * while the broken one sat at zero for 9, so two is a clean separator.
 */
export interface SiteHealth {
  /** Consecutive runs that parsed zero job links from a page that did load. */
  zeroRuns: number;
  /** ISO time of the last run that parsed at least one job link. */
  lastJobLinksAt?: string;
  /** ISO time of the first run in the current zero streak. */
  zeroSince?: string;
  /** Total anchors on the listing page in the most recent zero-link run. */
  lastLinks?: number;
  /** Set while the listing answers with a wall, until a run gets past it. */
  wall?: ListingWall;
}

/** 'auth' a login wall, 'bot' a CAPTCHA the solver could not clear. */
export type WallKind = 'auth' | 'bot';

export interface ListingWall {
  kind: WallKind;
  /** ISO time of the first run in the current walled streak. */
  since: string;
  /** Where the latest walled run landed. */
  landedUrl?: string;
}

export type HealthState = Record<string, SiteHealth>;

export interface DegradedSite extends SiteHealth {
  site: string;
  /** Distinguishes a broken parser from a page that never rendered. */
  reason: 'no-job-links' | 'empty-page';
}

export const healthPath = (): string => path.join(config.dataDir, 'site-health.json');

export function loadHealth(): HealthState {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(healthPath(), 'utf8'));
    return raw && typeof raw === 'object' ? (raw as HealthState) : {};
  } catch {
    return {}; // absent or corrupt — start clean
  }
}

/** Sites whose zero streak has reached the alert threshold, worst first. */
export function degradedSites(
  state: HealthState = loadHealth(),
  threshold = config.siteHealthZeroRuns,
): DegradedSite[] {
  return Object.entries(state)
    .filter(([, h]) => h.zeroRuns >= threshold)
    .map(([site, h]) => ({
      ...h,
      site,
      reason: (h.lastLinks ?? 0) > 0 ? ('no-job-links' as const) : ('empty-page' as const),
    }))
    .sort((a, b) => b.zeroRuns - a.zeroRuns);
}
