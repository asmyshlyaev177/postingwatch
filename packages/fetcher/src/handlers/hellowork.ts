import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { markdownOf } from './detail-page.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const MAIN_HOST = 'www.hellowork.com';
const SEARCH_PATH = /^\/fr-fr\/emploi\/recherche\.html$/;
// Employer pages (`/fr-fr/entreprises/<slug>-<id>.html`) and category listings end in .html too.
const POSTING_PATH = /^\/fr-fr\/emplois\/\d+\.html$/;

const isHelloworkHost = (host: string): boolean => host === MAIN_HOST || host === 'hellowork.com';

/** The search and the postings; employer pages, category listings and the rest stay generic. */
export function isHelloworkPage(url: string): boolean {
  const u = parseUrl(url);
  if (!u || !isHelloworkHost(u.hostname)) return false;
  return SEARCH_PATH.test(u.pathname) || POSTING_PATH.test(u.pathname);
}

function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !isHelloworkHost(u.hostname) || !POSTING_PATH.test(u.pathname)) return null;
  return `https://${MAIN_HOST}${u.pathname}`;
}

function parseListPageLinks(html: string, pageUrl = `https://${MAIN_HOST}`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

const textOf = (el: { text(): string }): string => el.text().replace(/\s+/g, ' ').trim();

// "Publiée le 12/10/2026" is day first, which chrono would read as December.
function publishedDate($: cheerio.CheerioAPI): string | undefined {
  const line = $('#offer-panel > p')
    .toArray()
    .map((el) => textOf($(el)))
    .find((text) => text.startsWith('Publiée le'));
  const match = /(\d{2})\/(\d{2})\/(\d{4})/.exec(line ?? '');
  return match ? `${match[3]}-${match[2]}-${match[1]}` : undefined;
}

// Every section and fold-out of the posting: "À noter" (skills and constraints such as office
// days), missions, profile, employer and extras. The JSON-LD glues list items together.
function descriptionOf($: cheerio.CheerioAPI): string | undefined {
  const panel = $('#offer-panel');
  panel.find('button, #candidate-skills-intro').remove();
  // A section heading wraps its words in a <div>, which would leave the markdown heading empty.
  panel.find('h2').each((_, el) => {
    $(el).text(textOf($(el)));
  });
  const parts = panel
    .find('section, details')
    .toArray()
    .map((el) => markdownOf($(el)).trim())
    .filter((part) => part !== '');
  return parts.length > 0 ? parts.join('\n\n') : undefined;
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const $ = cheerio.load(html);
  const h1 = $('#offer-panel h1').first();
  const title = textOf(h1.find('[data-cy="jobTitle"]'));
  // An anonymous employer ("Cette entreprise souhaite rester anonyme") prints nothing after the title.
  const company = textOf(h1.children().not('[data-cy="jobTitle"]').first());
  return {
    title: title || undefined,
    company: company || undefined,
    date: publishedDate($),
    description: descriptionOf($),
  };
}

const TELETRAVAIL: Record<string, WorkType[]> = {
  'Télétravail complet': ['remote'],
  'Télétravail partiel': ['hybrid'],
  // An office job with occasional home days, as apec's "Ponctuel autorisé".
  'Télétravail occasionnel': ['hybrid', 'on-site'],
};

// Only the header's tags: the similar offers below carry their own. No tag is no answer, since
// "Pas de télétravail" prints none either (3 of 3 such postings, 2026-10-24).
function parseWorkTypes(html: string): WorkType[] {
  const $ = cheerio.load(html);
  const tags = $('#offer-panel').children().first().find('li').toArray();
  const label = tags.map((el) => textOf($(el))).find((text) => text in TELETRAVAIL);
  return label ? TELETRAVAIL[label]! : [];
}

// The header's first item: "Lyon 3e - 69", or a country for a posting abroad ("Suisse").
function parseLocation(html: string): string | null {
  const $ = cheerio.load(html);
  const place = $('#offer-panel h1').first().nextAll('ul').first().children('li').first();
  return textOf(place) || null;
}

// An expired posting answers 410 with a greyed card under this line and no posting panel.
function shouldSkipDetail(html: string): string | null {
  const $ = cheerio.load(html);
  if ($('#offer-panel').length > 0) return null;
  return /Cette offre d.emploi.*n.est plus disponible/.test(textOf($('main'))) ? 'closed' : null;
}

// Plain HTTPS: 12 of 12 postings answered 200, server-rendered (2026-10-24). The JSON-LD is missing
// on 3 of 11 and marks partiel postings TELECOMMUTE too, so every field comes off the posting panel.
export const helloworkHandler: SiteHandler = {
  name: 'hellowork',
  requiredFields: ['posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  parseLocation,
  shouldSkipDetail,
  detailSource: { kind: DETAIL_SOURCE.http },
};
