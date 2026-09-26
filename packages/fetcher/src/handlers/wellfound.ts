import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import { parseWorkTypeGeneric } from './work-type.js';
import type { SiteHandler } from './types.js';

// DataDome captcha on unauthenticated traffic, so no site-specific selector is
// reliable — the generic JSON-LD path covers the rare hydrated page.

// Job URLs: /jobs/<numeric-id>-<slug>
function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, 'https://wellfound.com');
      if (!u.hostname.endsWith('wellfound.com')) return;
      if (!/^\/jobs\/\d+/.test(u.pathname)) return;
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

function parseDetailPage(html: string): { date?: string; company?: string; description?: string } {
  const generic = parseDetailPageGeneric(html);
  const $ = cheerio.load(html);
  // data-testid="startup-header" wraps the company logo + name link.
  // The <a href="/company/..."> within it links to the company profile; its text is the company name.
  const companyText = $('[data-testid="startup-header"] a[href^="/company/"]')
    .first()
    .text()
    .replace(/\s+/g, ' ')
    .trim();
  const company = generic.company ?? (companyText || undefined);
  return {
    ...generic,
    company,
    description:
      extractDescription(html, ['.job-listing-description', '[class*="description"]']) ?? undefined,
  };
}

export const wellfoundHandler: SiteHandler = {
  parseListPageLinks,
  parseDetailPage,
  parseWorkType: parseWorkTypeGeneric,
  parseLocation: parseLocationGeneric,
};
