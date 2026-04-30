import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import type { SeenStore } from './types.js';

const SEEN_FILE = path.join(config.dataDir, 'seen.json');

function load(): SeenStore {
  if (!fs.existsSync(SEEN_FILE)) return { seen: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')) as unknown;
    // Migrate old format { [siteKey]: string[] } to new flat format
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const obj = raw as Record<string, unknown>;
      if (!Array.isArray(obj['seen'])) {
        const allIds = Object.values(obj)
          .flat()
          .filter((v): v is string => typeof v === 'string');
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

/** Return URLs from the list that have not been seen yet. */
export function filterUnseenUrls(urls: string[]): string[] {
  const store = load();
  const seen = new Set(store.seen);
  return urls.filter((u) => !seen.has(stripQuery(u)));
}

/** Persist a list of URLs as seen (no dedup check needed — caller already filtered). */
export function markUrlsSeen(urls: string[]): void {
  if (urls.length === 0) return;
  const store = load();
  const seen = new Set(store.seen);
  for (const u of urls) seen.add(stripQuery(u));
  store.seen = [...seen];
  save(store);
}
