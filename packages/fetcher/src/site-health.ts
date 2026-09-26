import fs from 'node:fs';
import { config } from '@jobbot/core/config';
import { healthPath, loadHealth } from '@jobbot/core/health/site-health';
import type { HealthState } from '@jobbot/core/health/site-health';
import { loadSiteConfigs } from './sites.js';
import type { FetchResult } from './types.js';

function saveHealth(state: HealthState): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(healthPath(), JSON.stringify(state, null, 2));
}

/**
 * Record each site's zero-link streak. What counts toward it, and what leaves it
 * untouched, is pinned by site-health.test.ts.
 */
export function recordRun(results: FetchResult[], now = new Date()): HealthState {
  const active = new Set(loadSiteConfigs().map((s) => s.name));
  const state: HealthState = Object.fromEntries(
    Object.entries(loadHealth()).filter(([site]) => active.has(site)),
  );

  for (const r of results) {
    if (r.error || r.authRequired || r.botBlocked || !r.linkStats) continue;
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

  saveHealth(state);
  return state;
}
