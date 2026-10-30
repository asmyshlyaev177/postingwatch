// Type imports only: the extension bundles this file into every LinkedIn page.
import type { WorkType } from './work-types.js';
import { CLOSED_SKIP_REASON } from './types.js';

/**
 * What LinkedIn's two readers (the fetcher's handler over cheerio, the extension over the live
 * DOM) decide from a posting's text. Both go by these rules, so the verdicts match.
 */

const RELATIVE_DATE = /^(?:just now|\d+\s+(?:second|minute|hour|day|week|month|year)s?\s+ago)$/i;
const POSTED_PREFIX = /^(?:Posted|Reposted)\b/i;

/** "3 days ago" or "just now", the whole text. */
export const isRelativeDate = (text: string): boolean => RELATIVE_DATE.test(text.trim());

/** A relative date, or the "Posted 3 days ago" line LinkedIn shows in a posting's header. */
export const isPostedDate = (text: string): boolean =>
  POSTED_PREFIX.test(text.trim()) || isRelativeDate(text);

/**
 * In priority order: the logged-in block first, classic and guest layouts after. Substrings in any
 * case, because LinkedIn renames them: data-sdui-component gave way to componentkey on 2026-10-06.
 */
export const ABOUT_THE_JOB_SELECTOR =
  '[componentkey*="aboutthejob" i], [id*="aboutthejob" i], [data-sdui-component*="aboutthejob" i]';
/**
 * The logged-in description's text, since its block lost every key (seen 2026-10-30). The company's
 * posts below reuse the box, so it ranks after the keyed block and only the first one is read.
 */
export const DESCRIPTION_TEXT_BOX_SELECTOR = '[data-testid="expandable-text-box"]';
export const DESCRIPTION_FALLBACK_SELECTORS = [
  '#job-details',
  '[class*="jobs-description" i]',
  '[class*="jobs-box__html" i]',
  '[class*="description__text" i]',
  '[class*="show-more-less-html" i]',
];

/** The badge is a leaf whose whole text is the arrangement; "Remote-first culture" prose is not. */
export function workTypeOfBadge(text: string): WorkType | null {
  // SPAs emit camelCase-joined text ("RemoteFull-time").
  const t = text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase();
  if (/^remote(?:$|[ ·])/.test(t)) return 'remote';
  if (/^hybrid(?:$|[ ·])/.test(t)) return 'hybrid';
  if (/^(?:on-site|on site|onsite)(?:$|[ ·])/.test(t)) return 'on-site';
  return null;
}

/** Why a posting is skipped before classification, from its visible text; undefined keeps it. */
export function skipReasonOf(text: string): string | undefined {
  const lc = text.toLowerCase();
  if (lc.includes('no longer accepting applications')) return CLOSED_SKIP_REASON;
  // A repost resets the counter, so a high count is the old posting's.
  if (/\breposted\b/.test(lc)) return undefined;
  if (lc.includes('over 100 people clicked apply')) return '>100 clicked apply';
  // Before the bare count, or "Over 100 applicants" reports as exactly 100.
  const over = lc.match(/\bover\s+(\d[\d,]*)\s+applicants?\b/);
  if (over) return `>${over[1]} applicants`;
  const count = lc.match(/(\d[\d,]*)\+?\s+applicants?\b/);
  const n = count ? Number(count[1]!.replace(/,/g, '')) : 0;
  return n >= 100 ? `${n} applicants` : undefined;
}

// The sidebar opens with this line (594 stored texts, 2026-10-24); "Meet the hiring team" alone also occurs in interview prose.
// It runs to "About the job" or the end, which is safe only because the extension strips the header blocks, never the description.
const REACH_OUT = /(?:^|\n)People you can reach out to(?=\n)[\s\S]*?(?=\nAbout the job(?:\n|$)|$)/;

/** The page text without LinkedIn's hiring-team section, so no member's name is stored or sent on. */
export function stripHiringTeam(text: string): string {
  return text.replace(REACH_OUT, '');
}
