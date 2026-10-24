import * as cheerio from 'cheerio';
import {
  parseDetailPageGeneric,
  extractDescription,
  skipWithoutJobPosting,
} from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';

const HOST = 'www.jobillico.com';
// /<lang path>/<employer handle>/<title slug>/<id>; the id alone keys it, a wrong slug redirects.
const POSTING_PATH = /^\/(?:en\/job-offer|fr\/offre-d-emploi)\/[^/]+\/[^/]+\/\d+$/;

// Cards link `?lshs=…&lijn=…` tracking, which changes per search.
function postingLink(href: string, base: string): string | null {
  try {
    const u = new URL(href, base);
    return u.host === HOST && POSTING_PATH.test(u.pathname) ? `${u.origin}${u.pathname}` : null;
  } catch {
    return null;
  }
}

function parseListPageLinks(html: string, pageUrl = `https://${HOST}`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  // The JSON-LD title is sentence-cased by the board ("Senior ai software developer"), 13 of 13
  // postings on 2026-10-24; the heading keeps the employer's own.
  const heading = cheerio.load(html)('h1').first().text().replace(/\s+/g, ' ').trim();
  return {
    ...generic,
    title: heading || generic.title,
    // The rendered block read the JSON-LD's text word for word on 5 of 5 postings (2026-10-24).
    description:
      generic.description || extractDescription(html, ['.description__content']) || undefined,
  };
}

// Plain HTTPS: 13 of 13 postings answered 200 with JSON-LD to a browser UA (2026-10-24).
// No work type: the employer's "Telecommuting" tick sets TELECOMMUTE on hybrid postings too.
export const jobillicoHandler: SiteHandler = {
  name: 'jobillico',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseLocation: parseLocationGeneric,
  shouldSkipDetail: skipWithoutJobPosting,
  detailSource: { kind: DETAIL_SOURCE.http },
};
