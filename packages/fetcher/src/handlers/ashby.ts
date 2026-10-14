import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { normalizeWorkType } from '../ats/providers.js';
import { singleWorkType } from './work-type.js';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import type { SiteHandler } from './types.js';

// jobs.ashbyhq.com is a React SPA but ships a full JobPosting JSON-LD block in
// <head>, so the generic parser covers title/company/date/description.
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
      generic.description ??
      extractDescription(html, ['.ashby-job-posting-content', 'main']) ??
      undefined,
  };
}

// No parseWorkTypesJsonLd fallback: Ashby marks hybrid postings TELECOMMUTE as well
// as remote ones (Sitecore, Mecka and Omni, checked 2026-10-03).
function readWorkType(html: string): WorkType | null {
  const $ = cheerio.load(html);
  const heading = $('.ashby-job-posting-left-pane h2').filter((_, h) =>
    /^location type$/i.test($(h).text().trim()),
  );
  return normalizeWorkType(heading.first().next().text());
}

export const ashbyHandler: SiteHandler = {
  name: 'ashby',
  requiredFields: ['company', 'posted', 'description'],
  parseDetailPage,
  parseWorkTypes: singleWorkType(readWorkType),
  parseLocation: parseLocationGeneric,
};
