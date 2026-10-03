import type { JobFacts } from '@jobbot/api/contract';
import { htmlToMarkdown } from '@jobbot/api/markdown';

type WorkType = NonNullable<JobFacts['workTypes']>[number];

/** The board's host, which is also the site name the fetcher gives LinkedIn. */
const SITE = 'www.linkedin.com';
const TEXT_CAP = 60_000;
const RELATIVE_DATE = /^(?:just now|\d+\s+(?:second|minute|hour|day|week|month|year)s?\s+ago)$/i;
const POSTED = /^(?:Posted|Reposted)\b/i;
const APPLICANTS = /applicants?|clicked apply/i;

/** In priority order: the logged-in SDUI block first, classic and guest layouts after. */
const DESCRIPTION_SELECTORS = [
  '[data-sdui-component$="aboutTheJob"]',
  '#job-details',
  '.jobs-description__content',
  '.jobs-box__html-content',
  '.description__text',
  '.show-more-less-html__markup',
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

/** What the pane shows, a line per block: innerText follows the page's own layout. */
function linesOf(el: Element): string {
  const text = el instanceof HTMLElement ? el.innerText : (el.textContent ?? '');
  return text
    .replace(/[ \t]*\n\s*/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** The URL a posting is sent under, whatever page it was read on. */
export function postingUrl(id: string): string {
  return `https://${SITE}/jobs/view/${id}/`;
}

/** The posting on screen: `currentJobId` on a search or collection, the path on a posting page. */
export function openJobId(href: string): string | null {
  const url = new URL(href);
  return (
    url.searchParams.get('currentJobId') ?? url.pathname.match(/\/jobs\/view\/(\d+)/)?.[1] ?? null
  );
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
 * The nearest ancestor of the description that also links to this posting.
 * Nearest, because a guest list's card links to it too, from outside the pane.
 */
function findPane(description: Element, id: string): { pane: Element; links: Element[] } | null {
  const doc = description.ownerDocument;
  const links = linksToPosting(doc, id).filter((a) => !description.contains(a));
  for (let el = description.parentElement; el && el !== doc.body; el = el.parentElement) {
    if (links.some((a) => el.contains(a))) return { pane: el, links };
  }
  return null;
}

/** "Title | Company | LinkedIn", which the tab shows for the open posting; a title may hold " | " itself. */
function fromTabTitle(doc: Document): { title?: string; company?: string } {
  const parts = doc.title.split(' | ').map((p) => p.trim());
  if (parts.length < 3 || !/^linkedin/i.test(parts[parts.length - 1]!)) return {};
  return { title: parts.slice(0, -2).join(' | '), company: parts[parts.length - 2] };
}

/**
 * The tab title, unless the pane does not show it yet (the tab lags a new
 * selection); then the longest link, since a posting page links its own badges.
 */
function titleOf(
  pane: Element,
  links: Element[],
  paneText: string,
  tabTitle?: string,
): string | undefined {
  if (tabTitle && paneText.includes(tabTitle)) return tabTitle;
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

/** The "Location · Posted · Applicants" line: a <p> whose own text carries the dots. */
function metaOf(pane: Element): { location?: string; posted?: string } {
  const line = [...pane.querySelectorAll('p')].find((p) =>
    [...p.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes('·')),
  );
  const spans = line ? [...line.querySelectorAll('span')].map(textOf).filter(Boolean) : [];
  const isDate = (s: string) => POSTED.test(s) || RELATIVE_DATE.test(s);
  return {
    location: spans.find((s) => !isDate(s) && !APPLICANTS.test(s))?.slice(0, 200),
    posted: spans.find(isDate),
  };
}

/** The badge is a leaf whose whole text is the arrangement; "Remote-first culture" prose is not. */
export function workTypeOfBadge(text: string): WorkType | null {
  const t = text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase();
  if (/^remote(?:$|[ ·])/.test(t)) return 'remote';
  if (/^hybrid(?:$|[ ·])/.test(t)) return 'hybrid';
  if (/^(?:on-site|on site|onsite)(?:$|[ ·])/.test(t)) return 'on-site';
  return null;
}

/** LinkedIn's badge names one arrangement. */
function workTypesOf(pane: Element): WorkType[] | undefined {
  for (const el of pane.querySelectorAll('span, li')) {
    if (el.children.length > 0) continue;
    const badge = workTypeOfBadge(el.textContent ?? '');
    if (badge) return [badge];
  }
  return undefined;
}

/** What the LinkedIn handler skips before classification, so the verdicts match. */
function skipReasonOf(text: string): string | undefined {
  const lc = text.toLowerCase();
  // The API reads this reason as a look that found the posting closed (CLOSED_SKIP_REASON).
  if (lc.includes('no longer accepting applications')) return 'closed';
  // A repost resets the counter, so a high count is the old posting's.
  if (/\breposted\b/.test(lc)) return undefined;
  if (lc.includes('over 100 people clicked apply')) return '>100 clicked apply';
  const over = lc.match(/\bover\s+(\d[\d,]*)\s+applicants?\b/);
  if (over) return `>${over[1]} applicants`;
  const count = lc.match(/(\d[\d,]*)\+?\s+applicants?\b/);
  const n = count ? Number(count[1]!.replace(/,/g, '')) : 0;
  return n >= 100 ? `${n} applicants` : undefined;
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
  const id = openJobId(href);
  if (!id) return null;
  const description = findDescription(doc);
  if (!description) return null;
  const found = findPane(description, id);
  return found ? { id, description, ...found } : null;
}

export function readPosting({ id, description, pane, links }: OpenPosting): JobFacts {
  const text = textOf(pane);
  const tab = fromTabTitle(pane.ownerDocument);
  return {
    url: postingUrl(id),
    site: SITE,
    text: linesOf(pane).slice(0, TEXT_CAP),
    title: titleOf(pane, links, text, tab.title),
    company: companyOf(pane) ?? tab.company,
    description: htmlToMarkdown(description).replace(/^(?:#+ )?About the job\s*/i, ''),
    ...metaOf(pane),
    workTypes: workTypesOf(pane),
    skipReason: skipReasonOf(text),
  };
}

/** The facts of the posting open on the page, or null while the pane is not showing it yet. */
export function readOpenJob(doc: Document, href: string): JobFacts | null {
  const open = findOpenPosting(doc, href);
  return open ? readPosting(open) : null;
}
