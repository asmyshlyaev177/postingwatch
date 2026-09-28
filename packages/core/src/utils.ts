import type { WorkType } from './types.js';

// Only type imports: the browser extension bundles this module to cover LinkedIn's
// cards by the same rules the classifier drops postings by.

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A keyword as counted: case, punctuation and a trailing "js" dropped, so React.js is React. */
function toKeywordKey(keyword: string): string {
  // + and # stay, or C++ and C# would both be "c".
  const bare = keyword.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, '');
  // Only a suffix: containment would fold Java into JavaScript, and "js" alone would vanish.
  return bare.length > 2 && bare.endsWith('js') ? bare.slice(0, -2) : bare;
}

/** The most keywords a posting can hold: a list's spellings of one technology count once. */
export function countDistinctKeywords(keywords: string[]): number {
  return new Set(keywords.map(toKeywordKey)).size;
}

type Span = readonly [start: number, end: number];

function findSpans(text: string, needle: string): Span[] {
  const spans: Span[] = [];
  if (!needle) return spans;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
    spans.push([at, at + needle.length]);
  }
  return spans;
}

/**
 * The keywords `text` holds, as a substring in any case; spellings of one count once. A match
 * inside a longer keyword's match is that keyword: Java in JavaScript, JS in Node.js.
 */
export function findKeywords(text: string, keywords: string[]): string[] {
  const lc = text.toLowerCase();
  const spans = keywords.map((keyword) => findSpans(lc, keyword.toLowerCase()));
  const all = spans.flat();
  const standsAlone = ([start, end]: Span) =>
    !all.some(([s, e]) => s <= start && end <= e && e - s > end - start);
  const found = new Map<string, string>();
  keywords.forEach((keyword, i) => {
    const key = toKeywordKey(keyword);
    if (!found.has(key) && spans[i].some(standsAlone)) found.set(key, keyword);
  });
  return [...found.values()];
}

/** Returns the first stop-word found in title (case-insensitive, whole-word), or null. */
export function matchesStopWord(title: string, stopWords: string[]): string | null {
  if (!title || stopWords.length === 0) return null;
  for (const word of stopWords) {
    const re = new RegExp(`(?<![a-zA-Z0-9])${escapeRegExp(word)}(?![a-zA-Z0-9])`, 'i');
    if (re.test(title)) return word;
  }
  return null;
}

/**
 * Case- and whitespace-insensitive containment, with internal whitespace runs
 * collapsed on both sides: "Acme Corp" matches "Acme  Corp Inc", not "Acmecorp".
 */
export function matchesBlacklistedCompany(
  company: string | undefined,
  blacklist: string[],
): string | null {
  if (!company || blacklist.length === 0) return null;
  const normalized = company.replace(/\s+/g, ' ').trim();
  for (const entry of blacklist) {
    const needle = entry.replace(/\s+/g, ' ').trim();
    if (!needle) continue;
    const re = new RegExp(`(?<![a-zA-Z0-9])${escapeRegExp(needle)}(?![a-zA-Z0-9])`, 'i');
    if (re.test(normalized)) return entry;
  }
  return null;
}

/**
 * True when `workType` is not among `allowed`, which accepts any when empty. An unknown
 * one mismatches only under `skipUnknown`, for sites always displaying it.
 */
export function isWorkTypeMismatch(
  workType: WorkType | null,
  allowed: readonly WorkType[],
  skipUnknown = false,
): boolean {
  if (allowed.length === 0) return false;
  if (workType === null) return skipUnknown;
  return !allowed.includes(workType);
}

/**
 * True when a hybrid or on-site posting's location names none of `allowed` (a
 * case-insensitive substring). Remote postings, and an unknown place, pass.
 */
export function isLocationNotAllowed(
  location: string | null,
  workType: WorkType | null,
  allowed: readonly string[],
): boolean {
  if (allowed.length === 0) return false;
  if (workType !== 'hybrid' && workType !== 'on-site') return false;
  if (!location) return false;
  const lc = location.toLowerCase();
  return !allowed.some((needle) => lc.includes(needle.toLowerCase()));
}

/** Handles "Job Title | Company | Site" and "Job Title | Company". */
export function companyFromTitle(title: string | undefined): string | null {
  if (!title) return null;
  const parts = title.split(' | ');
  if (parts.length >= 3) return parts[parts.length - 2] || null;
  if (parts.length === 2) return parts[1] || null;
  return null;
}

/**
 * A specific posting rather than a nav page: a query-param job ID, 4+ digits in
 * the path, or a 5+ char alphanumeric slug carrying a digit.
 */
export function isSpecificJobUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    // mailto:/tel: parse fine and their "path" carries digits, so without this
    // a support address reads as a job id.
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const { pathname } = parsed;
    const segments = pathname.split('/').filter(Boolean);

    // Query-param job IDs: Indeed uses ?jk=HEXID on /rc/clk paths
    const jk = parsed.searchParams.get('jk');
    if (jk && /^[a-z0-9]{8,}$/i.test(jk)) return true;

    if (segments.length === 0) return false;
    // 4+ consecutive digits anywhere in path
    if (/\d{4,}/.test(pathname)) return true;
    // Slug-style ID: any segment ≥5 chars, alphanumeric+hyphen/underscore,
    // with at least one digit. Distinguishes IDs from nav words like "browse".
    return segments.some((seg) => /^[a-z0-9][a-z0-9_-]{4,}$/i.test(seg) && /[0-9]/.test(seg));
  } catch {
    return false;
  }
}

/**
 * Indeed lists jobs behind /rc/clk?jk=, a tracker that 302s cross-origin.
 * Rewriting keeps us same-origin, where the CDP WebSocket survives.
 */
export function normalizeJobUrl(url: string): string {
  try {
    const u = new URL(url);
    if (/(^|\.)indeed\./i.test(u.hostname) && /\/rc\/clk/i.test(u.pathname)) {
      const jk = u.searchParams.get('jk');
      if (jk) return `${u.origin}/viewjob?jk=${jk}`;
    }
    return url;
  } catch {
    return url;
  }
}

/**
 * Rejects if `promise` outlives `ms`. A rejection arriving after the timeout won
 * the race is swallowed, which would otherwise kill the process on Node 15+.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  promise.catch(() => {});
  let timer: NodeJS.Timeout;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms: ${label}`)), ms);
    }),
  ]);
}
