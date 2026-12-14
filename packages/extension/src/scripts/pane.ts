import type { JobFacts } from '@postingwatch/api/contract';
import { htmlToMarkdown } from '@postingwatch/core/html-markdown';
import {
  ABOUT_THE_JOB_SELECTOR,
  DESCRIPTION_FALLBACK_SELECTORS,
  DESCRIPTION_TEXT_BOX_SELECTOR,
  isPostedDate,
  skipReasonOf,
  stripHiringTeam,
  workTypeOfBadge,
} from '@postingwatch/core/linkedin-rules';

type WorkType = NonNullable<JobFacts['workTypes']>[number];

/** The board's host, which is also the site name the fetcher gives LinkedIn. */
const SITE = 'www.linkedin.com';
const TEXT_CAP = 60_000;
const APPLICANTS = /applicants?|clicked apply/i;

const DESCRIPTION_SELECTORS = [
  ABOUT_THE_JOB_SELECTOR,
  DESCRIPTION_TEXT_BOX_SELECTOR,
  ...DESCRIPTION_FALLBACK_SELECTORS,
];

/** Text nodes joined by spaces: adjacent inline elements do not run together as in textContent. */
function textOf(el: Element): string {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('script, style')) continue;
    const text = node.textContent?.trim();
    if (text) parts.push(text);
  }
  return parts.join(' ').replace(/\s+/g, ' ');
}

/** What an element shows, a line per block: innerText follows the page's own layout. */
function shownLines(el: Element): string[] {
  const text = el instanceof HTMLElement ? el.innerText : (el.textContent ?? '');
  return text
    .replace(/[ \t]*\n\s*/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
    .split('\n');
}

/** A block's lines without its buttons' labels ("Save", "Easy Apply", "… more"): those are the page's. */
function linesOf(el: Element): string {
  const labels = new Set([...el.querySelectorAll('button')].flatMap(shownLines));
  return shownLines(el)
    .filter((line) => !labels.has(line))
    .join('\n');
}

/** The URL a posting is sent under, whatever page it was read on. */
export function postingUrl(id: string): string {
  return `https://${SITE}/jobs/view/${id}/`;
}

const POSTING_PATH = /\/jobs\/view\/(\d+)/;

/**
 * The posting on screen: `currentJobId` on a search or collection, which shows it in a pane beside
 * the list, or the path on the posting's own page, which LinkedIn lays out differently.
 */
function locatePosting(href: string): { id: string; isOwnPage: boolean } | null {
  const url = new URL(href);
  const selected = url.searchParams.get('currentJobId');
  if (selected) return { id: selected, isOwnPage: false };
  const viewed = url.pathname.match(POSTING_PATH)?.[1];
  return viewed ? { id: viewed, isOwnPage: true } : null;
}

/** The posting on screen, by the id its URL names. */
export function openJobId(href: string): string | null {
  return locatePosting(href)?.id ?? null;
}

function findDescription(doc: Document): HTMLElement | null {
  for (const selector of DESCRIPTION_SELECTORS) {
    for (const el of doc.querySelectorAll<HTMLElement>(selector)) {
      if (textOf(el).length > 50) return el;
    }
  }
  return null;
}

/** Links whose own path is this posting's; a Premium upsell carries the posting URL in its query. */
function linksToPosting(doc: Document, id: string): Element[] {
  const path = new RegExp(`^/jobs/view/(?:[^/]*-)?${id}/?$`);
  return [...doc.querySelectorAll('a[href*="/jobs/view/"]')].filter((a) => {
    try {
      return path.test(new URL(a.getAttribute('href') ?? '', doc.baseURI).pathname);
    } catch {
      return false;
    }
  });
}

/**
 * The pane's own blocks, which LinkedIn keys by the posting id ("JobDetails_AboutTheCompany_<id>").
 * A posting page whose badges are plain text has no link to itself (2026-12-14); a list card is keyed otherwise.
 */
const blocksKeyedTo = (doc: Document, id: string): Element[] => [
  ...doc.querySelectorAll(`[componentkey^="JobDetails"][componentkey$="_${id}"]`),
];

/** A "Location · Posted · Applicants" line: a <p> whose own text carries the dots. */
const isMetaLine = (p: Element): boolean =>
  [...p.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes('·'));

/** Above the description, where a posting's header is: what follows it belongs to other blocks. */
function isAbove(el: Element, description: Element): boolean {
  const position = el.compareDocumentPosition(description);
  return (
    (position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 &&
    (position & Node.DOCUMENT_POSITION_CONTAINED_BY) === 0
  );
}

/** The meta line nearest above the description, which is the header's. */
const metaLineAbove = (root: ParentNode, description: Element): Element | undefined =>
  [...root.querySelectorAll('p')].findLast((p) => isMetaLine(p) && isAbove(p, description));

/**
 * The nearest ancestor of the description that links to this posting (a guest list's card does too, from outside).
 * A posting's own page names itself below the description too, so there the ancestor must also hold the header.
 */
function findPane(
  description: Element,
  id: string,
  isOwnPage: boolean,
): { pane: Element; links: Element[] } | null {
  const doc = description.ownerDocument;
  const links = linksToPosting(doc, id).filter((a) => !description.contains(a));
  // Not on a search page: the list's cards sit above its pane, each with a meta line of its own.
  const header = isOwnPage ? metaLineAbove(doc, description) : undefined;
  // A search pane's keyed blocks sit below its title link, and only the header line lifts the pane past them.
  const keyed = header ? blocksKeyedTo(doc, id).filter((b) => !description.contains(b)) : [];
  const marks = [...links, ...keyed];
  let nearest: Element | null = null;
  for (let el = description.parentElement; el && el !== doc.body; el = el.parentElement) {
    if (!marks.some((m) => el.contains(m))) continue;
    if (!header || el.contains(header)) return { pane: el, links };
    nearest ??= el;
  }
  return nearest ? { pane: nearest, links } : null;
}

/** "Title | Company | LinkedIn", which the tab shows for the open posting; a title may hold " | " itself. */
function fromTabTitle(doc: Document): { title?: string; company?: string } {
  const parts = doc.title.split(' | ').map((p) => p.trim());
  if (parts.length < 3 || !/^linkedin/i.test(parts[parts.length - 1]!)) return {};
  return { title: parts.slice(0, -2).join(' | '), company: parts[parts.length - 2] };
}

/**
 * The tab title, unless the posting does not show it yet (the tab lags a new
 * selection); then the longest link, since a posting page links its own badges.
 */
function titleOf(
  pane: Element,
  links: Element[],
  postingText: string,
  tabTitle?: string,
): string | undefined {
  if (tabTitle && postingText.includes(tabTitle)) return tabTitle;
  const longest = links
    .filter((a) => pane.contains(a))
    .map(textOf)
    .sort((a, b) => b.length - a.length)[0];
  return longest || tabTitle;
}

function companyOf(pane: Element): string | undefined {
  const link = pane.querySelector('a[href*="/company/"]');
  const name = link ? textOf(link).replace(/\s*\d[\d,]*\s+followers?.*$/i, '') : '';
  return name || undefined;
}

/** Location and date off the header's meta line. */
function metaOf(pane: Element, description: Element): { location?: string; posted?: string } {
  const line = metaLineAbove(pane, description);
  const spans = line ? [...line.querySelectorAll('span')].map(textOf).filter(Boolean) : [];
  return {
    location: spans.find((s) => !isPostedDate(s) && !APPLICANTS.test(s))?.slice(0, 200),
    posted: spans.find(isPostedDate),
  };
}

export { workTypeOfBadge };

// A signed-in page leaves the arrangement off many on-site postings, so one shown without it is on-site.
export const UNLABELLED_WORK_TYPE: WorkType = 'on-site';

// A signed-out page never shows the arrangement, so it states none (guest markup seen 2026-11-05).
const isGuestPage = (doc: Document): boolean =>
  doc.querySelector('[data-tracking-control-name^="public_jobs"], .top-card-layout') !== null;

/** LinkedIn's badge names one arrangement, in the header: the description may list "Remote" too. */
function workTypesOf(pane: Element, description: Element): WorkType[] | undefined {
  if (isGuestPage(pane.ownerDocument)) return undefined;
  for (const el of pane.querySelectorAll('span, li')) {
    if (!isAbove(el, description)) break;
    if (el.children.length > 0) continue;
    const badge = workTypeOfBadge(el.textContent ?? '');
    if (badge) return [badge];
  }
  return [UNLABELLED_WORK_TYPE];
}

/** The posting open on the page, and where it sits in it. */
export interface OpenPosting {
  id: string;
  description: HTMLElement;
  pane: Element;
  links: Element[];
}

/** Null while the pane is not showing the posting the URL names yet. */
export function findOpenPosting(doc: Document, href: string): OpenPosting | null {
  const shown = locatePosting(href);
  if (!shown) return null;
  const description = findDescription(doc);
  if (!description) return null;
  const found = findPane(description, shown.id, shown.isOwnPage);
  return found ? { id: shown.id, description, ...found } : null;
}

/**
 * The posting's own blocks: the pane's header blocks above the description, and the description.
 * The rest is LinkedIn's (Premium, the company with its posts, more jobs) and would weigh on the
 * fingerprint the API merges copies by, and on its keyword check.
 */
function postingBlocks(pane: Element, description: Element): Element[] {
  return [...[...pane.children].filter((block) => isAbove(block, description)), description];
}

/**
 * The posting's lines without the hiring team's names, which the API stores and the hand-off sends on.
 * Only the header is stripped: the sidebar sits above the description, and a cut must never reach it.
 */
function postingTextOf(blocks: Element[], description: Element): string {
  const headerLines = blocks.filter((block) => block !== description).map(linesOf);
  const header = stripHiringTeam(headerLines.filter(Boolean).join('\n'));
  return [header, linesOf(description)].filter(Boolean).join('\n').slice(0, TEXT_CAP);
}

export function readPosting({ id, description, pane, links }: OpenPosting): JobFacts {
  const blocks = postingBlocks(pane, description);
  const postingText = blocks.map(textOf).join(' ');
  const tab = fromTabTitle(pane.ownerDocument);
  const workTypes = workTypesOf(pane, description);
  return {
    url: postingUrl(id),
    site: SITE,
    text: postingTextOf(blocks, description),
    title: titleOf(pane, links, postingText, tab.title),
    company: companyOf(pane) ?? tab.company,
    description: htmlToMarkdown(description).replace(/^(?:#+ )?About the job\s*/i, ''),
    ...metaOf(pane, description),
    // Left out, not empty: the API refuses an empty list.
    ...(workTypes && { workTypes }),
    skipReason: skipReasonOf(postingText),
  };
}

/** The facts of the posting open on the page, or null while the pane is not showing it yet. */
export function readOpenJob(doc: Document, href: string): JobFacts | null {
  const open = findOpenPosting(doc, href);
  return open ? readPosting(open) : null;
}

/** What every LinkedIn posting shows, so a read without one is the reader's miss. */
const SHOWN_FIELDS = ['title', 'company', 'location', 'posted', 'description'] as const;
export type ShownField = (typeof SHOWN_FIELDS)[number];

const isBlank = (value: JobFacts[ShownField]): boolean => !value?.trim();

/** The fields every posting shows that this read came back without, in a fixed order. */
export function missingFields(facts: JobFacts): ShownField[] {
  return SHOWN_FIELDS.filter((field) => isBlank(facts[field]));
}
