import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { singleWorkType, workTypeFromLocationText } from './work-type.js';
import type { SiteHandler } from './types.js';

// Postings at jobs.jobvite.com/{company}/job/{id} embed a JobPosting JSON-LD in
// <body>, which omits the hiring company — recovered from the path instead.
function companyFromUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).pathname.split('/').filter(Boolean)[0];
  } catch {
    return undefined;
  }
}

function parseDetailPage(
  html: string,
  url?: string,
): { title?: string; company?: string; date?: string; description?: string } {
  const generic = parseDetailPageGeneric(html);
  return {
    ...generic,
    company: generic.company || companyFromUrl(url),
    description:
      generic.description ?? extractDescription(html, ['.jv-job-detail-description']) ?? undefined,
  };
}

// "<category> | <place> [| <place>…] [| (Req. #n)]" under the title.
function parseLocation(html: string): string | null {
  const meta = cheerio.load(html)('.jv-job-detail-meta').first();
  meta.find('.jv-inline-separator').replaceWith('|');
  const [, ...parts] = meta.text().split('|');
  const place = parts
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s && !/^\(Req\b/i.test(s))
    .join(', ');
  return place ? place.slice(0, 300) : null;
}

// No work-type field: employers type "Remote" into the place.
function readWorkType(html: string): WorkType | null {
  return workTypeFromLocationText(parseLocation(html));
}

export const jobviteHandler: SiteHandler = {
  name: 'jobvite',
  requiredFields: ['company', 'posted', 'description'],
  parseDetailPage,
  parseWorkTypes: singleWorkType(readWorkType),
  parseLocation,
};
