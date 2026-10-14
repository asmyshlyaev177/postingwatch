import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import type { WorkType } from '@postingwatch/core/types';
import { stripNoise } from './html-utils.js';
import { singleWorkType, workTypeFromLocationText } from './work-type.js';
import type { SiteHandler } from './types.js';

/**
 * Four link shapes: this SPA route, the public board, and two `?gh_jid=` forms.
 * The SPA route is rewritten to the public board — see CLAUDE.md.
 */
const SPA_JOB_PATH = /^\/jobs\/([A-Za-z0-9][A-Za-z0-9._-]*)\/(\d+)\/?$/;

function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, 'https://my.greenhouse.io');

      const spa = u.hostname === 'my.greenhouse.io' ? SPA_JOB_PATH.exec(u.pathname) : null;
      const hasPathId = /\/jobs\/\d+/.test(u.pathname);
      const hasGhJid = /^\d+$/.test(u.searchParams.get('gh_jid') ?? '');
      if (!spa && !hasPathId && !hasGhJid) return;

      // Rewritten SPA links drop the filter/tracking query entirely; the rest
      // keep theirs so gh_jid-style IDs survive.
      const normalized = spa ? `https://job-boards.greenhouse.io/${spa[1]}/jobs/${spa[2]}` : u.href;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
      }
    } catch {
      // ignore malformed hrefs
    }
  });

  return urls;
}

// <div class="job__location">, holding anything from "Remote" to a
// comma-separated list of cities.
function parseLocation(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  stripNoise($);
  const txt = $('.job__location').first().text().replace(/\s+/g, ' ').trim();
  return txt ? txt.slice(0, 300) : null;
}

// No JSON-LD here, and companyFromTitle only splits on " | " — so company is
// parsed off the <title> or the dedup silently never fires. See CLAUDE.md.
function titleAndCompany($: cheerio.CheerioAPI, url: string): { title?: string; company?: string } {
  const pageTitle = $('title').first().text().replace(/\s+/g, ' ').trim();
  const m = /^Job Application for (.+?) at (.+)$/.exec(pageTitle);

  const title =
    $('meta[property="og:title"]').attr('content')?.replace(/\s+/g, ' ').trim() ||
    $('h1.job__title, .job__title').first().text().replace(/\s+/g, ' ').trim() ||
    m?.[1].trim() ||
    undefined;

  // Fall back to the board slug in the URL ("inkind"), which is stable but
  // lower-cased — the <title> spelling is the presentable one, so prefer it.
  const slug = /job-boards\.greenhouse\.io\/([^/]+)\/jobs\//.exec(url)?.[1];
  const company = m?.[2].trim() || slug || undefined;

  return { title, company };
}

function parseDetailPage(
  html: string,
  url = '',
): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  const $ = cheerio.load(html);
  const fromTags = titleAndCompany($, url);
  return {
    ...generic,
    title: generic.title || fromTags.title,
    company: generic.company || fromTags.company,
    // og:description on these pages is the location ("Remote, US"), not prose —
    // never let it stand in for the description.
    description: extractDescription(html, ['.job__description']) ?? undefined,
  };
}

// No work-type field: employers type "Remote" or "Hybrid" into the location.
function readWorkType(html: string): WorkType | null {
  return workTypeFromLocationText(parseLocation(html));
}

export const greenhouseHandler: SiteHandler = {
  name: 'greenhouse',
  requiredFields: ['company', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: singleWorkType(readWorkType),
  parseLocation,
};
