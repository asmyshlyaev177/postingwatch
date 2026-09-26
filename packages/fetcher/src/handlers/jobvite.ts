import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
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

export const jobviteHandler: SiteHandler = {
  parseDetailPage,
};
