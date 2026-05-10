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
 * Returns null when no recognisable ID is found in the path.
 *
 * Detection priority:
 *  1. UUID — compact (32 hex) or hyphenated (8-4-4-4-12) anywhere in the path
 *  2. Longest numeric run of 4+ digits anywhere in the path
 *  3. Alphanumeric slug (5+ chars, at least one digit) in any path segment
 */
export function jobIdKey(url: string): string | null {
  try {
    const parsed = new URL(url);
    const { hostname, pathname } = parsed;

    // 0. Query-param job ID (Indeed: ?jk=HEXID on /rc/clk paths)
    const jk = parsed.searchParams.get('jk');
    if (jk && /^[a-z0-9]{8,}$/i.test(jk)) return `${hostname}:${jk.toLowerCase()}`;

    // 1. UUID — compact 32-char hex or standard hyphenated form
    const uuidMatch = pathname.match(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32}/i,
    );
    if (uuidMatch) return `${hostname}:${uuidMatch[0].replace(/-/g, '').toLowerCase()}`;

    // 2. Longest numeric run (classic job board IDs like Greenhouse, Lever)
    const numMatches = pathname.match(/\d{4,}/g);
    if (numMatches) {
      const id = numMatches.reduce((a, b) => (b.length > a.length ? b : a));
      return `${hostname}:${id}`;
    }

    // 3. Alphanumeric slug in any path segment (e.g. arc.dev "omdz9xhz1u")
    const segments = pathname.split('/').filter(Boolean);
    const slug = segments.find((s) => /^[a-z0-9]{5,}$/i.test(s) && /[0-9]/.test(s));
    if (slug) return `${hostname}:${slug.toLowerCase()}`;

    return null;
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

// Serializes concurrent write calls so parallel site workers don't overwrite each other.
let _writeLock: Promise<void> = Promise.resolve();

/** Persist a list of URLs as seen (both URL and job-id key). Safe to call concurrently. */
export function markUrlsSeen(urls: string[]): Promise<void> {
  if (urls.length === 0) return Promise.resolve();
  const next = _writeLock.then(() => {
    const store = load();
    const seen = new Set(store.seen);
    for (const u of urls) {
      for (const k of seenKeys(u)) seen.add(k);
    }
    store.seen = [...seen];
    save(store);
  });
  _writeLock = next.catch(() => {});
  return next;
}
