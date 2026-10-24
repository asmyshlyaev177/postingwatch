import * as cheerio from 'cheerio';
import { extractDescription, extractDescriptionSections } from './detail-page.js';
import { waitForStableText } from './wait-content.js';
import type { SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const MAIN_HOST = 'www.jobs.cz';
const POSTING_PATH = /^\/rpd\/(\d+)\/?$/;
// An /rpd/ link lands on the board, an employer profile on it (`/fp/<co>/<id>/`), or the employer's
// career site on a jobs.cz subdomain (`/pd/<id>/`, then `/detail-pozice` or `/vacancy-detail?id=…`).
const CAREER_POSTING_PATH = /^\/(?:pd\/\d+\/?|detail-pozice|vacancy-detail)$/;
// The board's own posting markup; a career site renders none of it.
const BOARD_POSTING = '[data-jobad="body"]';
const CAREER_POSTING = '.cp-detail__content';

const isBoardHost = (host: string): boolean => host === MAIN_HOST || host === 'jobs.cz';

/** The board, and the career-site postings its links redirect to; a career site's other pages stay generic. */
export function isJobsCzPage(url: string): boolean {
  const u = parseUrl(url);
  if (!u) return false;
  if (isBoardHost(u.hostname)) return true;
  return u.hostname.endsWith('.jobs.cz') && CAREER_POSTING_PATH.test(u.pathname);
}

// Cards link `?searchId=…&rps=…`; without the trailing slash the board answers 301.
function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !isBoardHost(u.hostname)) return null;
  const id = POSTING_PATH.exec(u.pathname)?.[1];
  return id ? `https://${MAIN_HOST}/rpd/${id}/` : null;
}

function parseListPageLinks(html: string, pageUrl = `https://${MAIN_HOST}/prace/`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();

const PAGE_LABEL = /^(?:Detail pozice|Vacancy detail)$/i;

// Career sites title a page "<title> - Detail pozice | <Co>", "<Co> | <title> - Vacancy detail"
// or "<title> - <Co>", so the employer is what is left once the title and the label are gone.
function companyFromPageTitle(pageTitle: string, title: string): string | undefined {
  const rest = title ? squash(pageTitle).replace(squash(title), ' | ') : squash(pageTitle);
  const parts = rest
    .split(/\s[|–-]\s/)
    .map((part) => part.trim())
    .filter((part) => part && !PAGE_LABEL.test(part));
  return parts.at(-1);
}

function careerSiteCompany($: cheerio.CheerioAPI, title: string): string | undefined {
  const listed = squash($('.cp-info__item--company dd').first().text());
  if (listed) return listed;
  return companyFromPageTitle($('meta[property="og:title"]').attr('content') ?? '', title);
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  description?: string;
} {
  const $ = cheerio.load(html);
  const title = squash($('h1').first().text());
  if ($(BOARD_POSTING).length > 0) {
    return {
      title: title || undefined,
      company: squash($('.JobDescriptionHeading + .IconWithText p').first().text()) || undefined,
      // The employer's introduction sits above the posting body, outside it.
      description:
        extractDescriptionSections(html, ['[data-test="jd-header-text"]', BOARD_POSTING]) ??
        undefined,
    };
  }
  return {
    title: title || undefined,
    company: careerSiteCompany($, title),
    description: extractDescription(html, [CAREER_POSTING]) ?? undefined,
  };
}

// Each career site is its employer's own template; these are the address slots seen on 8 of them
// (2026-10-24), in the order a site that prints two of them ranks them.
const CAREER_PLACES = [
  '.cp-info__item--location dd',
  '.cp-info__item--locality dd',
  '.cp-info__item--locality .cp-info__value',
  '.hero__info-item--locality span',
  '.hero__promo',
  '.cp-detail__info a[href*="maps"]',
];

function careerSitePlace($: cheerio.CheerioAPI): string | null {
  for (const selector of CAREER_PLACES) {
    const el = $(selector).first().clone();
    // "(Show on map)" follows an info-list address; the map link's own label is screen-reader text.
    el.find('a, .u-vhide').remove();
    const place = squash(el.text()).replace(/\s*\(\s*\)$/, '');
    if (place) return place;
  }
  return null;
}

function parseLocation(html: string): string | null {
  const $ = cheerio.load(html);
  const onBoard = squash($('[data-test="jd-info-location"]').first().text());
  if (onBoard) return onBoard;
  return careerSitePlace($);
}

// A browser, not plain HTTPS: 9 of 26 postings redirect to a career site whose widget draws the
// posting after load (figures in ./CLAUDE.md). No work type: the home-office tick sits on hybrids.
export const jobsczHandler: SiteHandler = {
  name: 'jobscz',
  requiredFields: ['company', 'description'],
  parseListPageLinks,
  parseDetailPage,
  parseLocation,
  // The widget drew 5 of 6 postings within 4.3 s; one took past 15 s on a second load.
  waitForDetailContent: waitForStableText([BOARD_POSTING, CAREER_POSTING], { timeoutMs: 15_000 }),
};
