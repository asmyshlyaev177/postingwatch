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

/**
 * Derive a domain-scoped job ID key from a URL, e.g. "remoteok.com:1130038".
 * Different URL shapes for the same job (short link vs full slug) share this key.
 * Returns null when no 4+ digit numeric ID is found in the path.
 */
export function jobIdKey(url: string): string | null {
  try {
    const { hostname, pathname } = new URL(url);
    const match = pathname.match(/\d{4,}/g);
    if (!match) return null;
    // Use the longest numeric segment as the canonical ID
    const id = match.reduce((a, b) => (b.length > a.length ? b : a));
    return `${hostname}:${id}`;
  } catch {
    return null;
  }
}

/** All keys (URL + job-id) that represent a URL in seen storage. */
function seenKeys(url: string): string[] {
  const keys = [stripQuery(url)];
  const jk = jobIdKey(url);
  if (jk) keys.push(jk);
  return keys;
}

/** Return URLs from the list that have not been seen yet (checks both URL and job-id key). */
export function filterUnseenUrls(urls: string[]): string[] {
  const store = load();
  const seen = new Set(store.seen);
  return urls.filter((u) => seenKeys(u).every((k) => !seen.has(k)));
}

/** Persist a list of URLs as seen (both URL and job-id key). */
export function markUrlsSeen(urls: string[]): void {
  if (urls.length === 0) return;
  const store = load();
  const seen = new Set(store.seen);
  for (const u of urls) {
    for (const k of seenKeys(u)) seen.add(k);
  }
  store.seen = [...seen];
  save(store);
}
