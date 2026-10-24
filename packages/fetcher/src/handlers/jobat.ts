import * as cheerio from 'cheerio';
import { extractDescription } from './detail-page.js';
import type { SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const MAIN_HOST = 'www.jobat.be';
// One posting answers under all three languages (`/fr/` says `emplois`); the key is the English path.
const POSTING_PATH = /^\/(?:en|nl)\/jobs\/([^/]+)\/job_(\d+)$|^\/fr\/emplois\/([^/]+)\/job_(\d+)$/;
// Every posting page is a result list with the posting in this pane, and so is a search (2026-10-24).
const PANE = '#jobdetail';

const isJobatHost = (host: string): boolean => host === MAIN_HOST || host === 'jobat.be';

/** A host test: other sites carry jobat.be links in their query strings. */
export function isJobatPage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && isJobatHost(u.hostname);
}

function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !isJobatHost(u.hostname)) return null;
  const m = POSTING_PATH.exec(u.pathname);
  if (!m) return null;
  const [slug, id] = m[1] ? [m[1], m[2]] : [m[3], m[4]];
  return `https://${MAIN_HOST}/en/jobs/${slug}/job_${id}`;
}

function parseListPageLinks(html: string, pageUrl = `https://${MAIN_HOST}`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// No JSON-LD JobPosting: the pane carries schema.org microdata instead (18 of 18 postings, 2026-10-24).
const microdata = (el: ReturnType<cheerio.CheerioAPI>, prop: string): string => {
  const node = el.find(`[itemprop="${prop}"]`).first();
  return (node.attr('content') ?? node.text()).replace(/\s+/g, ' ').trim();
};

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const pane = cheerio.load(html)(PANE);
  // The "others also viewed" carousel inside the pane names other employers, outside the microdata.
  const company = microdata(pane.find('[itemprop="hiringOrganization"]'), 'name');
  return {
    title: pane.find('h1').first().text().trim() || undefined,
    company: company || undefined,
    date: microdata(pane, 'datePosted') || undefined,
    description: extractDescription(html, [`${PANE} .JobDetails-content`]) ?? undefined,
  };
}

// "Gent, Ghent, BE": the region is the district, and a city that is its own repeats in it.
function parseLocation(html: string): string | null {
  const address = cheerio.load(html)(PANE).find('[itemprop="jobLocation"] [itemprop="address"]');
  const parts = ['addressLocality', 'addressRegion', 'addressCountry']
    .map((prop) => microdata(address, prop))
    .filter((part) => part.length > 0);
  const distinct = parts.filter((part, i) => part !== parts[i - 1]);
  return distinct.length > 0 ? distinct.join(', ') : null;
}

// An unknown id redirects to a category search, whose pane shows its first result without an h1.
function shouldSkipDetail(html: string): string | null {
  return cheerio.load(html)(`${PANE} h1`).length > 0 ? null : 'closed';
}

// Browser only: Cloudflare challenges a plain request. The pane alone is kept, since the filters and
// result list before it pass the extract cap; no work type, why in handlers/CLAUDE.md.
export const jobatHandler: SiteHandler = {
  name: 'jobat',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseLocation,
  shouldSkipDetail,
  detailHtmlRoot: PANE,
};
