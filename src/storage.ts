import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import type { Entry, SeenStore } from './types.js';

const SEEN_FILE = path.join(config.dataDir, 'seen.json');

function load(): SeenStore {
  if (!fs.existsSync(SEEN_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')) as SeenStore;
  } catch {
    return {};
  }
}

function save(store: SeenStore): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(SEEN_FILE, JSON.stringify(store, null, 2));
}

/**
 * Given all entries returned for a site, return only the ones whose id
 * has not been seen before, and persist the new ids.
 */
export function filterAndPersistNew(siteKey: string, entries: Entry[]): Entry[] {
  const store = load();
  const seen = new Set(store[siteKey] ?? []);

  const newEntries = entries.filter((e) => !seen.has(e.id));

  if (newEntries.length > 0) {
    store[siteKey] = [...seen, ...newEntries.map((e) => e.id)];
    save(store);
  }

  return newEntries;
}

/** Return all persisted seen ids for a site (for diagnostics). */
export function getSeenIds(siteKey: string): string[] {
  return load()[siteKey] ?? [];
}
