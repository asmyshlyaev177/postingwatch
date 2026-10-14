import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { singleWorkType } from './work-type.js';
import { markdownOf, parseDetailPageGeneric } from './detail-page.js';
import { stripNoise } from './html-utils.js';
import type { SiteHandler } from './types.js';

// Job URLs: /jobs/{numeric-id}-{slug}
function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a.job-title-link').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, 'https://jaabz.com');
      if (u.hostname !== 'jaabz.com') return;
      if (!/^\/jobs\/\d+-[a-z0-9-]+\/?$/.test(u.pathname)) return;
      if (!seen.has(u.href)) {
        seen.add(u.href);
        urls.push(u.href);
      }
    } catch {
      /* ignore */
    }
  });

  return urls;
}

// Pull a labelled value from the .overview-item-simple list in the sidebar.
function overviewValue($: cheerio.CheerioAPI, label: string): string | undefined {
  let val: string | undefined;
  $('.overview-item-simple').each((_, el) => {
    const lbl = $(el).find('.overview-label-simple').text().trim();
    if (lbl === label) {
      val = $(el).find('.overview-value-simple').text().replace(/\s+/g, ' ').trim() || undefined;
      return false;
    }
  });
  return val;
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  if (!html) return {};
  const $ = cheerio.load(html);

  // JSON-LD JobPosting covers datePosted + hiringOrganization
  const generic = parseDetailPageGeneric(html);

  const title = $('.hero-title').first().text().trim() || undefined;
  const company = generic.company ?? overviewValue($, 'Company');
  const date = generic.date ?? overviewValue($, 'Posted Date');
  const single = $('.content-single').first();
  single.find('.category-links-box').remove();
  const shown = markdownOf(single);
  // A page can show only the posting's first line while its JSON-LD holds the whole text, and
  // another shows more than its cut-short JSON-LD (2026-10-03): the longer one is the posting.
  const fromJsonLd = generic.description ?? '';
  const description = (fromJsonLd.length > shown.length ? fromJsonLd : shown) || undefined;

  return { title, company, date, description };
}

// The posting's own badge. A text scan read the nav's "Remote" link on every page.
function readWorkType(html: string): WorkType | null {
  return cheerio.load(html)('.hero-benefits-line .remote-inline').length > 0 ? 'remote' : null;
}

function parseLocation(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  stripNoise($);
  return overviewValue($, 'Location') ?? null;
}

export const jaabzHandler: SiteHandler = {
  name: 'jaabz',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: singleWorkType(readWorkType),
  parseLocation,
};
