import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric, markdownOf } from './detail-page.js';
import type { SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const ORIGIN = 'https://www.apec.fr';
const HOSTS = new Set(['www.apec.fr', 'apec.fr']);
const SEARCH_PATH = /^\/candidat\/recherche-emploi\.html\/emploi\/?$/;
// The offer number is digits and a letter ("179576464W").
const POSTING_PATH = /^\/candidat\/recherche-emploi\.html\/emploi\/detail-offre\/(\d+[A-Z])\/?$/;

const offerIdOf = (url: URL | null): string | null =>
  url && HOSTS.has(url.hostname) ? (POSTING_PATH.exec(url.pathname)?.[1] ?? null) : null;

/** The search and the postings; the advice pages, the account and the recruiter side stay generic. */
export function isApecPage(url: string): boolean {
  const u = parseUrl(url);
  if (!u || !HOSTS.has(u.hostname)) return false;
  return SEARCH_PATH.test(u.pathname) || offerIdOf(u) !== null;
}

// Cards link the offer with the search's own query (`?motsCles=…&selectedIndex=0&page=0`).
function parseListPageLinks(html: string, pageUrl = ORIGIN): string[] {
  const $ = cheerio.load(html);
  const ids = $('a[href]')
    .toArray()
    .map((el) => offerIdOf(parseUrl($(el).attr('href') ?? '', pageUrl)));
  return [...new Set(ids.filter((id): id is string => id !== null))].map(
    (id) => `${ORIGIN}/candidat/recherche-emploi.html/emploi/detail-offre/${id}`,
  );
}

// The JSON-LD description is the first section with its tags stripped, so paragraphs run together;
// the rendered column holds every section. Skills widget, recruiter and "Autres offres" are cut.
function descriptionOf(html: string): string | undefined {
  const $ = cheerio.load(html);
  const block = $('apec-poste-informations .col-lg-8 > .details-post').first();
  if (block.length === 0) return undefined;
  block.find('.added-skills-container').remove();
  block.children('div').each((_, el) => {
    const section = $(el);
    if (section.children().first().is('h4')) section.children('div').remove();
    else section.remove();
  });
  const markdown = markdownOf(block);
  return markdown.trim() ? markdown : undefined;
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  return { ...generic, description: descriptionOf(html) ?? generic.description };
}

// The employer's pick in the posting form; the search offers these three and no "none".
const TELETRAVAIL: Record<string, WorkType[]> = {
  'Total possible': ['remote'],
  'Partiel possible': ['hybrid'],
  // An office job with occasional home days, as Wellfound's "In office - WFH flexibility".
  'Ponctuel autorisé': ['hybrid', 'on-site'],
};

// No row is no answer: 207 of 321 "frontend" results carried no télétravail value (2026-10-24).
function parseWorkTypes(html: string): WorkType[] {
  const $ = cheerio.load(html);
  const row = $('apec-poste-informations .details-post')
    .toArray()
    .find((el) => $(el).children('h4').text().trim() === 'Télétravail');
  const value = row ? $(row).children('span').first().text().trim() : '';
  return TELETRAVAIL[value] ?? [];
}

// The header's last item, "Paris 01 - 75"; the JSON-LD address is uppercased ("PARIS 01, PARIS").
function parseLocation(html: string): string | null {
  const $ = cheerio.load(html);
  const place = $('apec-offre-metadata .details-offer-list li').last().text().trim();
  return place || null;
}

// A withdrawn offer answers 200 with this panel: "L'offre <title> <place> n'est plus en ligne".
const shouldSkipDetail = (html: string): string | null =>
  /n.est plus en ligne/.test(cheerio.load(html)('.block-erreur').text()) ? 'closed' : null;

// Browser detail source: DataDome answers a plain fetch of the pages and of the board's JSON API
// with a 403 challenge the browser passes by itself (2026-10-24); no posting sets jobLocationType.
export const apecHandler: SiteHandler = {
  name: 'apec',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  parseLocation,
  shouldSkipDetail,
};
