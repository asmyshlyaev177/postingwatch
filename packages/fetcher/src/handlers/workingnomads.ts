import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { stripNoise } from './html-utils.js';
import type { SiteHandler } from './types.js';

// Job URLs: /jobs/<slug>-<numeric-id>  (numeric id at the end of slug)
function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, 'https://www.workingnomads.com');
      if (!u.hostname.endsWith('workingnomads.com')) return;
      if (!/^\/jobs\/[a-z0-9-]+$/i.test(u.pathname)) return;
      const last = u.pathname.split('/').pop() ?? '';
      if (!/\d{4,}$/.test(last)) return;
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

// workingnomads.com detail pages show the date in a .jd-meta-line span:
// "Posted 1 day ago". Fall back to generic for JSON-LD when available.
function parseDetailPage(html: string): { date?: string; company?: string; description?: string } {
  const $ = cheerio.load(html);
  const txt = $('.jd-meta-line span')
    .filter((_, el) => /^posted\b/i.test($(el).text().trim()))
    .first()
    .text()
    .trim();
  const date = txt ? txt : parseDetailPageGeneric(html).date;
  // .jd-company contains an <a> linking to the company's remote-company page.
  const companyText = $('.jd-company a').first().text().replace(/\s+/g, ' ').trim();
  const company = companyText || undefined;
  return {
    date,
    company,
    description: extractDescription(html, ['.jd-description', 'article']) ?? undefined,
  };
}

// Geographic eligibility is the `.jd-meta-line` row carrying a `fa-map-marker`
// icon; employment type, seniority and posted date use different icons.
function parseLocation(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  stripNoise($);
  let result: string | null = null;
  $('.jd-meta-line').each((_, el) => {
    if ($(el).find('i.fa-map-marker').length === 0) return;
    const txt = $(el).find('span').first().text().replace(/\s+/g, ' ').trim();
    if (txt) {
      result = txt.slice(0, 200);
      return false;
    }
  });
  return result;
}

export const workingnomadsHandler: SiteHandler = {
  name: 'workingnomads',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseLocation,
};
