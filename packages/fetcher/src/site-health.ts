import fs from 'node:fs';
import { config } from '@postingwatch/core/config';
import { healthPath, loadHealth } from '@postingwatch/core/health/site-health';
import type { HealthState, ListingWall, SiteHealth } from '@postingwatch/core/health/site-health';
import { loadSiteConfigs } from './sites.js';
import type { FetchResult } from './types.js';

function saveHealth(state: HealthState): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(healthPath(), JSON.stringify(state, null, 2));
}

const isWalled = (r: FetchResult): boolean => !!(r.authRequired || r.botBlocked);

/**
 * Per site, a listing it walled this run, else null once one got past: a wall wins, since
 * that listing's postings were lost. A site whose every listing errored is left out.
 */
function wallsThisRun(results: FetchResult[]): Map<string, FetchResult | null> {
  const walls = new Map<string, FetchResult | null>();
  for (const r of results) {
    if (isWalled(r)) walls.set(r.site.name, r);
    else if (!r.error && !walls.get(r.site.name)) walls.set(r.site.name, null);
  }
  return walls;
}

/** `loaded` is the state before this run, which a standing wall's start is read from. */
function recordWalls(
  state: HealthState,
  loaded: HealthState,
  results: FetchResult[],
  now: Date,
): void {
  for (const [name, walled] of wallsThisRun(results)) {
    const current: SiteHealth = state[name] ?? { zeroRuns: 0 };
    const { wall: _previous, ...listing } = current;
    if (walled) {
      const wall: ListingWall = {
        kind: walled.authRequired ? 'auth' : 'bot',
        since: loaded[name]?.wall?.since ?? now.toISOString(),
        landedUrl: walled.landedUrl,
      };
      state[name] = { ...listing, wall };
    } else if (current.wall) {
      state[name] = listing;
    }
  }
}

/**
 * Record each site's zero-link streak and wall. What counts toward each, and what
 * leaves it untouched, is pinned by site-health.test.ts.
 */
export function recordRun(results: FetchResult[], now = new Date()): HealthState {
  const active = new Set(loadSiteConfigs().map((s) => s.name));
  const loaded = loadHealth();
  const state: HealthState = Object.fromEntries(
    Object.entries(loaded).filter(([site]) => active.has(site)),
  );

  for (const r of results) {
    if (r.error || isWalled(r) || !r.linkStats) continue;
    const name = r.site.name;
    const prev = state[name] ?? { zeroRuns: 0 };

    if (r.linkStats.jobLinks > 0) {
      state[name] = { zeroRuns: 0, lastJobLinksAt: now.toISOString() };
    } else {
      state[name] = {
        ...prev,
        zeroRuns: prev.zeroRuns + 1,
        zeroSince: prev.zeroRuns === 0 ? now.toISOString() : prev.zeroSince,
        lastLinks: r.linkStats.links,
      };
    }
  }
  recordWalls(state, loaded, results, now);

  saveHealth(state);
  return state;
}
