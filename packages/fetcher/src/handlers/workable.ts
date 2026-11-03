import * as cheerio from 'cheerio';
import {
  parseDetailPageGeneric,
  extractDescription,
  extractDescriptionSections,
} from './detail-page.js';
import { stripNoise } from './html-utils.js';
import type { SiteHandler } from './types.js';
import type { WorkType } from '@postingwatch/core/types';
import { singleWorkType } from './work-type.js';

// Workable's Markdown feed for agents, served as text/markdown with or without
// the .md (checked 2026-10-08); /view/<uuid> redirects to the page a person reads.
const AGENT_FEED_PATH =
  /^\/jobs\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.md)?$/i;
// The careers host's feed is /<account>/jobs/view/<code>, same rule (checked
// 2026-11-03); its posting page is /<account>/j/<code>/.
const CAREERS_FEED_PATH = /^\/([^/]+)\/jobs\/view\/([A-Za-z0-9]+)(?:\.md)?$/i;

/** The posting page a Workable feed URL stands for, or `url` itself. */
export function workablePostingPage(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  if (u.hostname === 'jobs.workable.com') {
    const id = AGENT_FEED_PATH.exec(u.pathname)?.[1];
    return id ? `${u.origin}/view/${id}` : url;
  }
  if (u.hostname === 'apply.workable.com') {
    const [, account, code] = CAREERS_FEED_PATH.exec(u.pathname) ?? [];
    return account && code ? `${u.origin}/${account}/j/${code}/` : url;
  }
  return url;
}

/**
 * Search pages list openings as /view/<base62-id>/<slug> cards, each link
 * appearing twice (title and card click area).
 */
function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, 'https://jobs.workable.com');
      if (!u.hostname.includes('workable.com')) return;

      // /view/<id>/<slug> — id is a base62 string of 20+ chars
      if (!/^\/view\/[A-Za-z0-9]{10,}\//.test(u.pathname)) return;

      const normalized = u.href;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
      }
    } catch {
      // ignore malformed hrefs
    }
  });

  return urls;
}

// Two hosts serve one posting with unrelated markup, so every field reads
// JSON-LD first and the body is collected across sections. See CLAUDE.md.
const DESCRIPTION_SECTIONS = [
  '[data-ui="job-description"]',
  '[data-ui="job-requirements"]',
  '[data-ui="job-benefits"]',
  '[data-ui="job-breakdown-description-parsed-html"]',
  '[data-ui="job-breakdown-requirements-parsed-html"]',
  '[data-ui="job-breakdown-benefits-parsed-html"]',
  // Fallback if the data-ui hooks are ever renamed. Overlaps the board
  // selectors above by design — extractDescriptionSections drops repeats.
  '[class*="parsedHtml__content"]:not([data-ui="company-description-parsed-html"])',
];

const TITLE_SELECTOR = '[data-ui="job-title"], [data-ui="overview-title"]';
const COMPANY_SELECTOR = '[data-ui="overview-company"]';
const LOCATION_SELECTOR = '[data-ui="job-location"], [data-ui="overview-location"]';
const WORKPLACE_SELECTOR = '[data-ui="job-workplace"], [data-ui="overview-workplace"]';
// "Posted today", "Posted few hours ago" — chrono-node resolves these.
const DATE_SELECTOR = '[data-ui="overview-date-posted"], [class*="jobOverview__text"]';

function text($: cheerio.CheerioAPI, selector: string): string {
  return $(selector).first().text().replace(/\s+/g, ' ').trim();
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  const $ = cheerio.load(html);

  const posted = $(DATE_SELECTOR)
    .filter((_, el) => /^posted\b/i.test($(el).text().trim()))
    .first()
    .text()
    .replace(/\s+/g, ' ')
    .trim();

  return {
    ...generic,
    title: generic.title || text($, TITLE_SELECTOR) || undefined,
    // The board prefixes it: "at Zipdev". Without a company the scraper can
    // neither match the blacklist nor run its company+title duplicate check.
    company: generic.company || text($, COMPANY_SELECTOR).replace(/^at\s+/i, '') || undefined,
    // Prefer the rendered relative date over JSON-LD datePosted: it tracks
    // reposts, so it is never older than the structured value.
    date: posted || generic.date,
    description:
      generic.description ||
      extractDescriptionSections(html, DESCRIPTION_SECTIONS) ||
      extractDescription(html, ['[class*="parsedHtml__content"]']) ||
      undefined,
  };
}

// Workable renders the arrangement as its own badge. No JSON-LD fallback:
// Workable marks hybrid postings TELECOMMUTE too (checked 2026-10-03).
function readWorkType(html: string): WorkType | null {
  if (!html) return null;
  const badge = text(cheerio.load(html), WORKPLACE_SELECTOR).toLowerCase();
  if (badge.startsWith('remote')) return 'remote';
  if (badge.startsWith('hybrid')) return 'hybrid';
  if (/^on[- ]?site/.test(badge)) return 'on-site';
  return null;
}

// The overview cell holds the location on both hosts. Values look like "Chile",
// "Argentina", "Costa Rica", or "Remote — Worldwide".
function parseLocation(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  stripNoise($);
  const txt = text($, LOCATION_SELECTOR);
  return txt ? txt.slice(0, 200) : null;
}

export const workableHandler: SiteHandler = {
  name: 'workable',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: singleWorkType(readWorkType),
  parseLocation,
};
