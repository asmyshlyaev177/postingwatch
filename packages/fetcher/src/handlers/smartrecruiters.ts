import * as cheerio from 'cheerio';
import { extractDescription } from './detail-page.js';
import type { SiteHandler } from './types.js';

// Postings expose their data as schema.org Microdata (itemprop=…), not JSON-LD,
// so parseDetailPageGeneric finds nothing and this reads the nodes directly.
function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const $ = cheerio.load(html);
  const title = $('[itemprop="title"]').first().text().replace(/\s+/g, ' ').trim() || undefined;
  // Company & location are carried in attributes (a <meta content> and a custom
  // <spl-job-location formattedAddress> element), not element text.
  const org = $('[itemprop="hiringOrganization"]').first();
  const company =
    org.find('[itemprop="name"]').first().attr('content')?.trim() ||
    org.find('[itemprop="name"]').first().text().trim() ||
    undefined;
  const dateEl = $('[itemprop="datePosted"]').first();
  const date = dateEl.attr('content')?.trim() || dateEl.text().trim() || undefined;
  const description =
    extractDescription(html, ['[itemprop="description"]', '.job-sections', '.jobad-main']) ??
    undefined;
  return { title, company, date, description };
}

function parseLocation(html: string): string | null {
  const $ = cheerio.load(html);
  const loc =
    $('spl-job-location').first().attr('formattedaddress')?.trim() ||
    $('[itemprop="jobLocation"]').first().text().replace(/\s+/g, ' ').trim();
  return loc || null;
}

export const smartrecruitersHandler: SiteHandler = {
  parseDetailPage,
  parseLocation,
};
