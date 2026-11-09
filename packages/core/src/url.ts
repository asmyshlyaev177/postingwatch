import { isRegexEntry, toEntryRegExp } from './url-regex-entry.js';
import { escapeRegExp } from './utils.js';

/** Query params that ARE the job id (Indeed ?jk=, levels.fyi ?jobId=, hr-manager ?ProjectId=, the
 *  jobs.cz career sites' ?id=); dropped, every posting on the host shares one key and one is read. */
const ID_PARAMS = ['jk', 'jobId', 'ProjectId', 'id'];

// `/jobs/view/<id>` or `/jobs/view/<slug>-<id>`: the id is the trailing run of digits.
const LINKEDIN_VIEW_PATH = /^\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/;

/** One posting reaches the store under every country subdomain's slug link and the extension's id-only link. */
function linkedInPostingKey(u: URL): string | null {
  if (u.hostname !== 'linkedin.com' && !u.hostname.endsWith('.linkedin.com')) return null;
  const id = LINKEDIN_VIEW_PATH.exec(u.pathname)?.[1];
  return id ? `https://www.linkedin.com/jobs/view/${id}/` : null;
}

/** A job's LinkedIn posting as the id-only link; `urls` first, because a merged job's `url` can be another board's. */
export function linkedInPostingOf({
  urls,
  url,
}: {
  urls: readonly string[];
  url: string;
}): string | null {
  const postings = [...urls, url].map((address) =>
    URL.canParse(address) ? linkedInPostingKey(new URL(address)) : null,
  );
  return postings.find((posting) => posting !== null) ?? null;
}

/**
 * The dedup key for a URL: the query string dropped, except a param that
 * carries the job id — without it every Indeed posting is one `/viewjob`.
 */
export function canonicalUrl(url: string): string {
  try {
    const u = new URL(url);
    const linkedIn = linkedInPostingKey(u);
    if (linkedIn) return linkedIn;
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

/** A blacklist entry lowercased, its scheme, `www.` and trailing `/` dropped. */
function bareBlacklistEntry(entry: string): string {
  return entry
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '');
}

// A `*` entry is matched against host and path together, so one pattern can name a
// folder on every host, e.g. any host's /wp-content/uploads/ folder.
function isUnderWildcardEntry(host: string, pathname: string, bare: string): boolean {
  const pattern = new RegExp(`^${bare.split('*').map(escapeRegExp).join('.*')}$`);
  return pattern.test(`${host}${pathname.replace(/\/+$/, '')}`);
}

function isUnderBlacklistEntry(host: string, pathname: string, entry: string): boolean {
  // A `re:` entry is searched, not anchored, and an unusable one blocks nothing.
  if (isRegexEntry(entry)) return toEntryRegExp(entry)?.test(`${host}${pathname}`) ?? false;
  const bare = bareBlacklistEntry(entry);
  if (!bare) return false;
  if (bare.includes('*')) return isUnderWildcardEntry(host, pathname, bare);
  const slash = bare.indexOf('/');
  const entryHost = slash === -1 ? bare : bare.slice(0, slash);
  if (host !== entryHost && !host.endsWith(`.${entryHost}`)) return false;
  if (slash === -1) return true;
  const path = bare.slice(slash);
  return pathname === path || pathname.startsWith(`${path}/`);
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

// The fetcher reads a page's text, and every document or image link it fetched was dropped
// as empty-page-text: 49 of 49 in the store on 2026-10-19, 37 of them from Google results.
const FILE_EXTENSIONS = new Set(['pdf', 'doc', 'docx', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']);

/** The extension of a link to a document or image rather than a page, or null. */
export function fileLinkExtension(url: string): string | null {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  const extension = /\.([a-z0-9]+)$/i.exec(pathname)?.[1].toLowerCase();
  return extension && FILE_EXTENSIONS.has(extension) ? extension : null;
}
