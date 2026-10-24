import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import {
  parseDetailPageGeneric,
  extractDescription,
  skipWithoutJobPosting,
} from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const MAIN_HOST = 'hh.ru';
const VACANCY_PATH = /^\/vacancy\/(\d+)\/?$/;
const SEARCH_PATH = /^\/search\/vacancy\/?$/;

// A regional host (spb.hh.ru) serves the same posting under the same id.
const isHhHost = (host: string): boolean => host === MAIN_HOST || host.endsWith(`.${MAIN_HOST}`);

/** The search and the postings; employer and catalogue pages stay generic. */
export function isHhPage(url: string): boolean {
  const u = parseUrl(url);
  if (!u || !isHhHost(u.hostname)) return false;
  return SEARCH_PATH.test(u.pathname) || VACANCY_PATH.test(u.pathname);
}

// Cards link `?query=…&hhtmFrom=…` tracking, so the id alone keys a posting.
function vacancyLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !isHhHost(u.hostname)) return null;
  const id = VACANCY_PATH.exec(u.pathname)?.[1];
  return id ? `https://${MAIN_HOST}/vacancy/${id}` : null;
}

function parseListPageLinks(html: string, pageUrl = `https://${MAIN_HOST}`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => vacancyLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// Classes are hashed (`magritte-*`) and change per release; `data-qa` names are stable.
const qaText = ($: cheerio.CheerioAPI, qa: string): string =>
  $(`[data-qa="${qa}"]`).first().text().replace(/\s+/g, ' ').trim();

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  const $ = cheerio.load(html);
  return {
    title: generic.title || qaText($, 'vacancy-title') || undefined,
    company: generic.company || qaText($, 'vacancy-company-name') || undefined,
    date: generic.date,
    description:
      generic.description ||
      extractDescription(html, ['[data-qa="vacancy-description"]']) ||
      undefined,
  };
}

// "Разъездной" (travelling) maps to none of the three, so it reads as unknown.
const WORK_FORMATS: Record<string, WorkType> = {
  удаленно: 'remote',
  гибрид: 'hybrid',
  'на месте работодателя': 'on-site',
};

// One sentence lists every format: "на месте работодателя, удалённо или гибрид".
function parseWorkTypes(html: string): WorkType[] {
  const stated = cheerio.load(html)('[data-qa="work-formats-text"] dd').first().text();
  const types = stated
    .toLowerCase()
    .replace(/ё/g, 'е')
    .split(/,|\sили\s/)
    .map((format) => WORK_FORMATS[format.replace(/\s+/g, ' ').trim()])
    .filter((type): type is WorkType => type !== undefined);
  return [...new Set(types)];
}

// Plain HTTPS: 14 of 14 postings answered 200 with JSON-LD to a browser UA (2026-10-24).
// No JSON-LD work-type rung: none of them set jobLocationType, remote ones included.
export const hhHandler: SiteHandler = {
  name: 'hh',
  requiredFields: ['company', 'posted', 'description', 'location', 'workType'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  parseLocation: parseLocationGeneric,
  shouldSkipDetail: skipWithoutJobPosting,
  detailSource: { kind: DETAIL_SOURCE.http },
};
