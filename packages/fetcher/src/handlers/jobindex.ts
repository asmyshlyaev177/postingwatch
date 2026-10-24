import * as cheerio from 'cheerio';
import { log } from '@postingwatch/core/debug';
import type { WorkType } from '@postingwatch/core/types';
import { HTTP_FETCH_HEADERS } from '../http-page.js';
import { extractDescription } from './detail-page.js';
import { DETAIL_SOURCE, LIST_SOURCE, type SiteHandler } from './types.js';
import { singleWorkType } from './work-type.js';
import { parseUrl } from './html-utils.js';

const MAIN_HOST = 'www.jobindex.dk';
// `/jobannonce/<tid>/<slug>`; the tid's letter is the ad's kind (h written, r crawled), and any
// slug or none serves it (2026-10-24).
const POSTING_PATH = /^\/jobannonce\/([a-z]\d+)(?:\/[^/]*)?$/;
// The group's click wrappers, `/c?t=<tid>`, seen on these hosts in card links (2026-10-24).
const WRAPPER_HOSTS = new Set(['jobindex.dk', MAIN_HOST, 'it-jobbank.dk', 'www.it-jobbank.dk']);
const WRAPPER_TIMEOUT_MS = 10_000;

const isJobindexHost = (host: string): boolean => host === MAIN_HOST || host === 'jobindex.dk';

/** A host test: other sites carry jobindex.dk links in their query strings. */
export function isJobindexPage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && isJobindexHost(u.hostname);
}

const isWrapper = (u: URL): boolean =>
  WRAPPER_HOSTS.has(u.hostname) && u.pathname === '/c' && u.searchParams.has('t');

// A Jobindex posting is cut to its id; an employer's page and a wrapper stay as linked.
function cardLink(href: string, base = `https://${MAIN_HOST}`): string | null {
  const u = parseUrl(href, base);
  if (!u || !/^https?:$/.test(u.protocol)) return null;
  const tid = isJobindexHost(u.hostname) ? POSTING_PATH.exec(u.pathname)?.[1] : undefined;
  if (tid) return `https://${MAIN_HOST}/jobannonce/${tid}`;
  if (isJobindexHost(u.hostname) && !isWrapper(u)) return null;
  return u.href;
}

function findResults(node: unknown): unknown[] | null {
  if (!node || typeof node !== 'object') return null;
  const results = (node as { searchResponse?: { results?: unknown } }).searchResponse?.results;
  if (Array.isArray(results)) return results;
  for (const child of Object.values(node)) {
    const found = findResults(child);
    if (found) return found;
  }
  return null;
}

const cardHtml = (result: unknown): string =>
  typeof (result as { html?: unknown })?.html === 'string' ? (result as { html: string }).html : '';

/**
 * The served search ships its cards as HTML strings in the `Stash` script, which the page's app
 * renders; the card's title link is the posting itself, its `/c?t=` only a click beacon.
 */
export function readSearchLinks(html: string): string[] {
  const blob = /var Stash = (\{[\s\S]*?\});\s*\/\/\]\]>/.exec(html)?.[1];
  const results = blob ? findResults(JSON.parse(blob)) : null;
  if (!results) throw new Error('jobindex: the search page carries no results script');
  const links = results.map((result) => {
    const href = cheerio.load(cardHtml(result))('h4 a[href]').first().attr('href');
    return href ? cardLink(href) : null;
  });
  return [...new Set(links.filter((link): link is string => link !== null))];
}

// The wrapper's target is only in its 302's Location, so it is read before the claim, cookieless.
async function resolveWrapper(href: string): Promise<string | null> {
  try {
    const res = await fetch(href, {
      headers: HTTP_FETCH_HEADERS,
      redirect: 'manual',
      signal: AbortSignal.timeout(WRAPPER_TIMEOUT_MS),
    });
    const location = res.headers.get('location');
    if (location) return cardLink(location, href);
    log(`[jobindex]   wrapper ${href} answered ${res.status} without a Location`, 'warn');
  } catch (err) {
    log(`[jobindex]   wrapper resolve failed: ${err instanceof Error ? err.message : err}`, 'warn');
  }
  return null;
}

async function fetchSearchLinks(url: string): Promise<string[]> {
  const res = await fetch(url, { headers: HTTP_FETCH_HEADERS });
  if (!res.ok) throw new Error(`jobindex search answered ${res.status}`);
  const links: string[] = [];
  // One by one: 1 card of 28 on two searches was wrapped (2026-10-24).
  for (const link of readSearchLinks(await res.text())) {
    const u = parseUrl(link);
    const target = u && isWrapper(u) ? await resolveWrapper(link) : link;
    if (target) links.push(target);
  }
  return [...new Set(links)];
}

// The HTTP fetch strips `<header>`, which holds the h1, the company and the town; the share
// button's title and the sidebar's company card survive it.
function postingTitle($: cheerio.CheerioAPI): string | undefined {
  const share = $('[data-share-title]').first().attr('data-share-title')?.trim();
  const og = $('meta[property="og:title"]').attr('content')?.trim();
  return share || og || $('title').first().text().split(' | ')[0]?.trim() || undefined;
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const $ = cheerio.load(html);
  return {
    title: postingTitle($),
    // A crawled ad's employer without a Jobindex profile has no card (2 of 7, 2026-10-24).
    company: $('.vp-card__name').first().text().trim() || undefined,
    date: $('.jobtext-sidebar-card time[datetime]').first().attr('datetime') || undefined,
    // An employer's branded layout has no Jobindex body block, only its own markup.
    description: extractDescription(html, ['.jobtext-jobad__body', 'main']) ?? undefined,
  };
}

const parseLocation = (html: string): string | null =>
  cheerio.load(html)('.jobtext-map__link').first().text().trim() || null;

const REMOTE_WORK_LABEL = /^(?:hjemmearbejde|remote work):$/i;
// The labels follow the posting's language. 3 of 3 "Muligt" postings read asked for office days
// each week, and "Not disclosed" sat on a posting saying it was on-site (2026-10-24).
const REMOTE_WORK: Record<string, WorkType> = {
  '100 % hjemmearbejde': 'remote',
  '100% remote': 'remote',
  muligt: 'hybrid',
  possible: 'hybrid',
  'tilbydes ikke': 'on-site',
  'not offered': 'on-site',
};

// The sidebar's `dt`/`dd`, or a branded page's `<p>` with a `<strong>` label per language.
function remoteWorkValue($: cheerio.CheerioAPI): string {
  const label = $('dt, strong')
    .filter((_, el) => REMOTE_WORK_LABEL.test($(el).text().trim()))
    .filter((_, el) => $(el).closest('.jobtext-jobad__body').length === 0)
    .first();
  if (label.is('dt')) return label.next('dd').text();
  const row = label.parent().clone();
  row.children('strong').remove();
  return row.text();
}

const readWorkType = (html: string): WorkType | null => {
  const value = remoteWorkValue(cheerio.load(html)).replace(/\s+/g, ' ').trim().toLowerCase();
  return REMOTE_WORK[value] ?? null;
};

// An expired posting redirects to jobindexarkiv.dk, which frames the saved copy (2026-10-24).
const shouldSkipDetail = (html: string): string | null =>
  cheerio.load(html)('.archive-container').length > 0 ? 'closed' : null;

// Partly an aggregator: a card links Jobindex's own copy or the employer's page, so each link is
// fetched with the handler of its host. Both the search and the postings answer plain HTTPS.
export const jobindexHandler: SiteHandler = {
  name: 'jobindex',
  requiredFields: ['description'],
  listSource: { kind: LIST_SOURCE.feed, fetchLinks: fetchSearchLinks },
  parseDetailPage,
  parseWorkTypes: singleWorkType(readWorkType),
  parseLocation,
  shouldSkipDetail,
  detailSource: { kind: DETAIL_SOURCE.http },
  perDomainDetailFetch: true,
};
