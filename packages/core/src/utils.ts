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

/** The keyword gate's bar; a minimum past what the list can count would drop every posting. */
export function keywordMinimum(keywords: string[], minKeywords: number): number {
  return Math.min(minKeywords, countDistinctKeywords(keywords));
}

type Span = readonly [start: number, end: number];

// Whole words only: as substrings "go", "sast" and "lever" sat in "good", "disaster" and "leverage",
// and one hit passes the gate (2026-10-09). A plural, a version or a js spelling still counts.
const WORD_SUFFIX = '(?:s|\\d+|\\.?js)?';

/** Where `text` holds the needle as a whole word, with a suffix a spelling adds. */
function findWordSpans(text: string, needle: string): Span[] {
  if (!needle) return [];
  const re = new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(needle)}${WORD_SUFFIX}(?![\\p{L}\\p{N}])`,
    'gu',
  );
  return [...text.matchAll(re)].map((m) => [m.index, m.index + m[0].length] as const);
}

/** The keywords `text` holds as whole words in any case; spellings count once, and a match inside
 *  a longer keyword's is that keyword (JS in Node.js). */
export function findKeywords(text: string, keywords: string[]): string[] {
  const lc = text.toLowerCase();
  const spans = keywords.map((keyword) => findWordSpans(lc, keyword.toLowerCase()));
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
 * True when none of a posting's `workTypes` is among `allowed`, which accepts any when empty.
 * An unknown arrangement mismatches only under `skipUnknown`, for sites always displaying it.
 */
export function isWorkTypeMismatch(
  workTypes: readonly WorkType[],
  allowed: readonly WorkType[],
  skipUnknown = false,
): boolean {
  if (allowed.length === 0) return false;
  if (workTypes.length === 0) return skipUnknown;
  return !workTypes.some((type) => allowed.includes(type));
}

/** The arrangements a posting offers that `allowed` accepts; all of them when it accepts any. */
export const acceptedWorkTypes = (
  workTypes: readonly WorkType[],
  allowed: readonly WorkType[],
): WorkType[] =>
  allowed.length === 0 ? [...workTypes] : workTypes.filter((type) => allowed.includes(type));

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
