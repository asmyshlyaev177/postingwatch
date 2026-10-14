import * as cheerio from 'cheerio';
import { log } from '@postingwatch/core/debug';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import { parseWorkTypesJsonLd } from './work-type.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';

// Static Hugo board; detail pages ship a full JSON-LD JobPosting. Links come off
// the job cards, not a path match — see CLAUDE.md.
function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('h2 a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (!href.startsWith('/remote-jobs/') && !href.startsWith('https://nodesk.co/remote-jobs/'))
      return;
    const card = $(el).closest('li');
    if (card.find('a[href*="/remote-companies/"]').length === 0) return;
    const absolute = href.startsWith('http') ? href : `https://nodesk.co${href}`;
    if (!seen.has(absolute)) {
      seen.add(absolute);
      urls.push(absolute);
    }
  });

  return urls;
}

// Expired postings stay listed — their body is replaced by a "no longer
// available" notice, so drop them before they reach the LLM gates.
function shouldSkipDetail(html: string): string | null {
  const $ = cheerio.load(html);
  const expired = $('a')
    .toArray()
    .some((el) => $(el).text().trim().toLowerCase() === 'job expired');
  if (expired) log('[nodesk] skipping (job expired)');
  return expired ? 'expired' : null;
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  return {
    ...generic,
    description:
      generic.description ?? extractDescription(html, ['main section', 'main']) ?? undefined,
  };
}

export const nodeskHandler: SiteHandler = {
  name: 'nodesk',
  requiredFields: ['company', 'posted', 'description', 'workType', 'location'],
  parseListPageLinks,
  parseDetailPage,
  shouldSkipDetail,
  parseWorkTypes: parseWorkTypesJsonLd,
  parseLocation: parseLocationGeneric,
  detailSource: { kind: DETAIL_SOURCE.http },
};
