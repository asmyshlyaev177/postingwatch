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

export const ashbyHandler: SiteHandler = {
  parseDetailPage,
  parseLocation: parseLocationGeneric,
};
