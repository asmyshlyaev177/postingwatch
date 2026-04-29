import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import type { Entry, SeenStore } from './types.js';

const SEEN_FILE = path.join(config.dataDir, 'seen.json');

function load(): SeenStore {
  if (!fs.existsSync(SEEN_FILE)) return { seen: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')) as unknown;
    // Migrate old format { [siteKey]: string[] } to new flat format
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const obj = raw as Record<string, unknown>;
      if (!Array.isArray(obj['seen'])) {
        const allIds = Object.values(obj).flat().filter((v): v is string => typeof v === 'string');
        return { seen: allIds };
      }
    }
    return raw as SeenStore;
  } catch {
    return { seen: [] };
  }
}

function save(store: SeenStore): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(SEEN_FILE, JSON.stringify(store, null, 2));
}

/** Strip query string from a URL for stable dedup keys. */
function stripQuery(url: string): string {
  try {
    const u = new URL(url);
    u.search = '';
    return u.toString();
  } catch {
    return url;
  }
}

/** Entry's dedup key: full URL (no query string) when available, else "siteKey:entryId". */
function seenKey(siteKey: string, entry: Entry): string {
  return entry.url ? stripQuery(entry.url) : `${siteKey}:${entry.id}`;
}

/** Return URLs from the list that have not been seen yet. */
export function filterUnseenUrls(urls: string[]): string[] {
  const store = load();
  const seen = new Set(store.seen);
  return urls.filter((u) => !seen.has(stripQuery(u)));
}

/**
 * Return only entries not seen before (globally, by URL or siteKey:id),
 * and persist the new keys.
 */
export function filterAndPersistNew(siteKey: string, entries: Entry[]): Entry[] {
  const store = load();
  const seen = new Set(store.seen);

  const newEntries = entries.filter((e) => !seen.has(seenKey(siteKey, e)));

  if (newEntries.length > 0) {
    for (const e of newEntries) seen.add(seenKey(siteKey, e));
    store.seen = [...seen];
    save(store);
  }

  return newEntries;
}
