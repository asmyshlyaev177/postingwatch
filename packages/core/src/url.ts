/** Query params that ARE the job id (Indeed's ?jk=, levels.fyi's ?jobId=). */
const ID_PARAMS = ['jk', 'jobId'];

/**
 * The dedup key for a URL: the query string dropped, except a param that
 * carries the job id — without it every Indeed posting is one `/viewjob`.
 */
export function canonicalUrl(url: string): string {
  try {
    const u = new URL(url);
    const kept: string[][] = ID_PARAMS.flatMap((p) => {
      const v = u.searchParams.get(p);
      return v ? [[p, v]] : [];
    });
    u.search = kept.length > 0 ? `?${new URLSearchParams(kept).toString()}` : '';
    return u.toString();
  } catch {
    return url;
  }
}

/** Hostname, or the raw string when it is not a URL. */
export function siteKey(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/**
 * A short display id like "remoteok.com:1130038", null when the path carries
 * none. A guess, never a dedup key: two postings under `/2026/...` share it.
 *
 * In priority order: a UUID (compact or hyphenated), then the longest run of 4+
 * digits, then a 5+ char alphanumeric slug carrying at least one digit.
 */
export function jobIdKey(url: string): string | null {
  try {
    const parsed = new URL(url);
    const { hostname, pathname } = parsed;

    // 0. Query-param job ID (Indeed: ?jk=HEXID; levels.fyi: ?jobId=; generic fallback)
    const jk = parsed.searchParams.get('jk');
    if (jk && /^[a-z0-9]{8,}$/i.test(jk)) return `${hostname}:${jk.toLowerCase()}`;
    const jobId = parsed.searchParams.get('jobId');
    // Digits only until levels.fyi moved to base36 on 2026-09-21; a stale rule
    // here costs the id key, not the job — every caller falls back to the URL.
    if (jobId && /^[a-z0-9]{6,}$/i.test(jobId)) return `${hostname}:${jobId}`;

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

/** A blacklist entry as host and optional path, lowercased, scheme, `www.` and trailing `/` dropped. */
function blacklistEntryParts(entry: string): { host: string; path: string | null } | null {
  const bare = entry
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '');
  if (!bare) return null;
  const slash = bare.indexOf('/');
  if (slash === -1) return { host: bare, path: null };
  return { host: bare.slice(0, slash), path: bare.slice(slash) };
}

function isUnderBlacklistEntry(host: string, pathname: string, entry: string): boolean {
  const parts = blacklistEntryParts(entry);
  if (!parts) return false;
  if (host !== parts.host && !host.endsWith(`.${parts.host}`)) return false;
  if (parts.path === null) return true;
  return pathname === parts.path || pathname.startsWith(`${parts.path}/`);
}

/** The BLACKLISTED_URLS entry a link falls under, as written, or null. */
export function matchesBlacklistedUrl(url: string, blacklist: string[]): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const pathname = parsed.pathname.toLowerCase();
  return blacklist.find((entry) => isUnderBlacklistEntry(host, pathname, entry)) ?? null;
}
