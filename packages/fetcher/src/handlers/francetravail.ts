import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { HTTP_FETCH_HEADERS } from '../http-page.js';
import { descriptionMarkdown, htmlToText } from './detail-page.js';
import { DETAIL_SOURCE, type CachedPosting, type SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const ORIGIN = 'https://candidat.francetravail.fr';
// The board refused this machine's connections for a minute after ~60 quick requests (2026-10-24).
const FETCH_TIMEOUT_MS = 20_000;
const HOST = new URL(ORIGIN).hostname;
const SEARCH_PATH = /^\/offres\/recherche\/?$/;
// Partner postings carry a numeric id, France Travail's own a 7-character one ("215KYSV").
const POSTING_PATH = /^\/offres\/recherche\/detail\/([0-9A-Z]+)\/?$/;
// Partner postings name no employer; the page prints this placeholder instead.
const NO_EMPLOYER = 'Enseigne non disponible';

const postingIdOf = (url: URL | null): string | null =>
  url?.hostname === HOST ? (POSTING_PATH.exec(url.pathname)?.[1] ?? null) : null;

const postingUrl = (id: string): string => `${ORIGIN}/offres/recherche/detail/${id}`;

/** The search and the postings; the SEO category pages under /offres/emploi stay generic. */
export function isFranceTravailPage(url: string): boolean {
  const u = parseUrl(url);
  if (u?.hostname !== HOST) return false;
  return SEARCH_PATH.test(u.pathname) || postingIdOf(u) !== null;
}

function parseListPageLinks(html: string, pageUrl = ORIGIN): string[] {
  const $ = cheerio.load(html);
  const ids = $('a[href]')
    .toArray()
    .map((el) => postingIdOf(parseUrl($(el).attr('href') ?? '', pageUrl)));
  return [...new Set(ids.filter((id): id is string => id !== null))].map(postingUrl);
}

interface Offer {
  title: string;
  description: string;
  company?: string;
  location?: string;
  updated?: string;
  contract?: string;
  salary?: string;
  about?: string;
}

const fieldOf = (obj: unknown, key: string): unknown =>
  obj && typeof obj === 'object' ? (obj as Record<string, unknown>)[key] : undefined;

const textAt = (obj: unknown, key: string): string | undefined => {
  const value = fieldOf(obj, key);
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};

function parseOffer(raw: unknown): Offer | null {
  const title = textAt(raw, 'intituleOffre');
  const description = textAt(raw, 'descriptif');
  if (!title || !description) return null;
  const company = textAt(fieldOf(raw, 'etablissement'), 'libelleEnseigne');
  return {
    title,
    description,
    company: company === NO_EMPLOYER ? undefined : company,
    location: textAt(raw, 'libelleLieuTravail'),
    updated: textAt(raw, 'dateDerniereModification'),
    contract: textAt(raw, 'syntheseContrat'),
    salary: textAt(raw, 'salaire'),
    about: textAt(raw, 'descriptionEntreprise'),
  };
}

const MONTHS = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
];

/** "01 octobre 2026" as 2026-10-01. */
function isoDateOf(frenchDate: string | undefined): string | undefined {
  const match = /^(\d{1,2}) (\p{L}+) (\d{4})$/u.exec(frenchDate ?? '');
  const month = match ? MONTHS.indexOf(match[2].toLowerCase()) + 1 : 0;
  if (!match || month === 0) return undefined;
  return `${match[3]}-${String(month).padStart(2, '0')}-${match[1].padStart(2, '0')}`;
}

// The hours line of the page's meta description: "Temps complet, télétravail partiel".
const TELETRAVAIL: Record<string, WorkType> = { complet: 'remote', partiel: 'hybrid' };

function workTypesOfPage(pageHtml: string): WorkType[] {
  const summary = cheerio.load(pageHtml)('meta[name="description"]').attr('content') ?? '';
  const term = /télétravail (\p{L}+)/iu.exec(summary)?.[1]?.toLowerCase();
  const type = term ? TELETRAVAIL[term] : undefined;
  return type ? [type] : [];
}

function postingOf(offer: Offer, pageHtml: string): CachedPosting {
  const workTypes = workTypesOfPage(pageHtml);
  const header = [offer.title, offer.company, offer.location, offer.contract, offer.salary]
    .concat(workTypes.length > 0 ? [`Workplace: ${workTypes.join(', ')}`] : [])
    .filter(Boolean)
    .join(' — ');
  const body = [offer.description, offer.about]
    .filter((part): part is string => part !== undefined)
    .map(htmlToText)
    .join('\n\n');
  const posting: CachedPosting = {
    text: `${header}\n\n${body}`.trim(),
    title: offer.title,
    company: offer.company,
    posted: isoDateOf(offer.updated),
    description: descriptionMarkdown(offer.description),
    location: offer.location,
  };
  if (workTypes.length > 0) posting.workTypes = workTypes;
  return posting;
}

// 204 is a withdrawn or unknown posting.
async function fetchOffer(id: string): Promise<Offer | null> {
  const res = await fetch(`${ORIGIN}/api-descriptifoffre/offre/${id}`, {
    headers: { ...HTTP_FETCH_HEADERS, Accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status === 204) return null;
  if (!res.ok) throw new Error(`offer ${id} answered ${res.status}`);
  return parseOffer(await res.json());
}

async function readPosting(url: string): Promise<CachedPosting | null> {
  const id = postingIdOf(parseUrl(url));
  if (!id) return null;
  // The page only adds the télétravail term, so losing it must not lose a posting the JSON answered.
  const [offer, page] = await Promise.all([
    fetchOffer(id),
    fetch(postingUrl(id), {
      headers: HTTP_FETCH_HEADERS,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
      .then((res) => res.text())
      .catch(() => ''),
  ]);
  return offer ? postingOf(offer, page) : null;
}

// The page's body is a shadow-DOM component drawn from the offer JSON, which no extractor sees,
// so the JSON is read; the page is fetched for its télétravail term alone (CLAUDE.md, 2026-10-24).
export const francetravailHandler: SiteHandler = {
  name: 'francetravail',
  requiredFields: ['posted', 'description', 'location'],
  parseListPageLinks,
  detailSource: { kind: DETAIL_SOURCE.cached, read: readPosting },
};
