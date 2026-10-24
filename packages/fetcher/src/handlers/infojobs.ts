import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { extractDescriptionSections } from './detail-page.js';
import { singleWorkType } from './work-type.js';
import type { ExtractContext, SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const ORIGIN = 'https://www.infojobs.net';
const HOSTS = new Set(['www.infojobs.net', 'infojobs.net']);
// `/<city>/<title slug>/of-i<hex>`; employer pages are `/<employer>/em-i<digits>`.
const POSTING_PATH = /^\/[^/]+\/[^/]+\/of-i[0-9a-f]+$/;
const SEARCH_PATH = /^\/(?:jobsearch\/search-results\/list\.xhtml|ofertas-trabajo(?:\/[^/]+)?)$/;

/** The search and the postings; employer pages and subdomains stay generic. */
export function isInfojobsPage(url: string): boolean {
  const u = parseUrl(url);
  if (!u || !HOSTS.has(u.hostname)) return false;
  return SEARCH_PATH.test(u.pathname) || POSTING_PATH.test(u.pathname);
}

// The list draws 5 cards and holds the rest as 135px placeholders until each scrolls into view
// (5 of 20 before a scroll, 20 of 20 after, in a background tab too; 2026-10-24).
const PLACEHOLDER = 'ul.ij-OfferList > div[style*="height"]';
const MAX_SCROLLS = 40;

async function applyFilters(ctx: ExtractContext): Promise<void> {
  const scrollNext = `(() => {
    const placeholder = document.querySelector(${JSON.stringify(PLACEHOLDER)});
    placeholder?.scrollIntoView({ block: 'center' });
    return placeholder !== null;
  })()`;
  for (let i = 0; i < MAX_SCROLLS && (await ctx.evaluate(scrollNext)) === true; i++) {
    await ctx.sleep(300);
  }
  await ctx.sleep(800);
}

function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !HOSTS.has(u.hostname) || !POSTING_PATH.test(u.pathname)) return null;
  return `${ORIGIN}${u.pathname}`;
}

// Scoped to the result list: the page also links postings from related searches.
function parseListPageLinks(html: string, pageUrl = ORIGIN): string[] {
  const $ = cheerio.load(html);
  const urls = $('ul.ij-OfferList a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

const MONTHS: Record<string, string> = {
  ene: 'January',
  feb: 'February',
  mar: 'March',
  abr: 'April',
  may: 'May',
  jun: 'June',
  jul: 'July',
  ago: 'August',
  sep: 'September',
  sept: 'September',
  oct: 'October',
  nov: 'November',
  dic: 'December',
};
const UNITS: Record<string, string> = { m: 'minutes', h: 'hours', d: 'days' };

// The board prints "Hace 5d" for a recent posting and "09 sept" for an older one, in Spanish,
// which the English date reader takes for neither. No exact date reaches the page's markup.
function postedOf(label: string): string | undefined {
  const [, count, unit] = /^Hace (\d+)\s*([mhd])$/i.exec(label) ?? [];
  if (count && unit) return `${count} ${UNITS[unit.toLowerCase()]} ago`;
  const [, day, month] = /^(\d{1,2}) ([a-z]+)\.?$/i.exec(label) ?? [];
  const name = month ? MONTHS[month.toLowerCase()] : undefined;
  return day && name ? `${Number(day)} ${name}` : undefined;
}

const headerText = ($: cheerio.CheerioAPI, selector: string): string | undefined =>
  $(`.ij-OfferDetailHeader ${selector}`).first().text().replace(/\s+/g, ' ').trim() || undefined;

// The posting's prose, then its "Requisitos" block (studies, experience, the skills it lists).
// The block under the prose (category, vacancies, salary) repeats the header and is left out.
function descriptionOf(html: string): string | undefined {
  const $ = cheerio.load(html);
  // Skills are adjacent tag links, which read as one glued word ("JavaSpring Boot") as text.
  $('.ij-OfferDetailRequirements-requiredSkills').each((_, el) => {
    const skills = $(el)
      .find('.sui-AtomTag-label')
      .toArray()
      .map((tag) => $(tag).text().trim());
    $(el).text(skills.join(', '));
  });
  return (
    extractDescriptionSections($.html(), [
      '.ij-OfferDetailPage-mainContent .ij-EnrichedTextArea-paragraph',
      '.ij-OfferDetailPage-mainContent article:has(> h3:contains("Requisitos")) > dl',
    ]) ?? undefined
  );
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const $ = cheerio.load(html);
  const published = headerText(
    $,
    '.ij-OfferDetailHeader-publishedAt [data-testid="sincedate-tag"]',
  );
  return {
    title: headerText($, 'h1'),
    company: headerText($, '.ij-OfferDetailHeader-companyLogo-companyName'),
    date: published ? postedOf(published) : undefined,
    description: descriptionOf(html),
  };
}

const headerItems = (html: string): string[] => {
  const $ = cheerio.load(html);
  return $('.ij-OfferDetailHeader-detailsList-item')
    .toArray()
    .map((el) => $(el).text().replace(/\s+/g, ' ').trim());
};

// The search's teleworking facet, printed as one item of the header's facts row.
const ARRANGEMENTS: Record<string, WorkType> = {
  'Solo teletrabajo': 'remote',
  Híbrido: 'hybrid',
  Presencial: 'on-site',
};

// "Sin especificar" postings print no item (2 of 2, 2026-10-24), so they read as unknown.
const workTypeOf = (html: string): WorkType | null =>
  headerItems(html)
    .map((item) => ARRANGEMENTS[item])
    .find((type) => type !== undefined) ?? null;

// The place heads the facts row on every posting seen (7 of 7), "Alcobendas (Madrid)".
const parseLocation = (html: string): string | null => headerItems(html)[0] ?? null;

// Browser detail source: a plain fetch of a posting or the search gets Imperva's Distil captcha
// page with status 200 (2026-10-24). No JSON-LD on any posting, so every field is read off the DOM.
export const infojobsHandler: SiteHandler = {
  name: 'infojobs',
  requiredFields: ['company', 'posted', 'description', 'location'],
  applyFilters,
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: singleWorkType(workTypeOf),
  parseLocation,
};
