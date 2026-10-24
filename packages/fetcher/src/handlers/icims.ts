import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric, extractDescriptionSections } from './detail-page.js';
import { readJobPostingsLd } from './html-utils.js';
import { parseWorkTypesJsonLd, workTypeFromLocationText, workTypesOf } from './work-type.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';

// /jobs/<id>/<slug>/job is a branded shell whose body is an iframe, so reading it yields only the
// chrome; the same path with ?in_iframe=1 is the posting itself, JSON-LD included (CLAUDE.md).
const JOB_PATH_RE = /^\/jobs\/(\d+)\//;

/** The posting document an iCIMS job link stands for, or `url` itself. */
export function icimsPostingPage(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const id = u.hostname.endsWith('.icims.com') ? JOB_PATH_RE.exec(u.pathname)?.[1] : undefined;
  return id ? `${u.origin}/jobs/${id}/job?in_iframe=1` : url;
}

// What iCIMS prints for every address field the employer left blank.
const BLANK = 'UNAVAILABLE';

function addressOf($: CheerioAPI): Record<string, unknown> {
  for (const posting of readJobPostingsLd($)) {
    const places = Array.isArray(posting.jobLocation) ? posting.jobLocation : [posting.jobLocation];
    for (const place of places) {
      const address = (place as { address?: unknown } | null)?.address;
      if (address && typeof address === 'object') return address as Record<string, unknown>;
    }
  }
  return {};
}

const filled = (address: Record<string, unknown>, keys: string[]): string[] =>
  keys
    .map((key) => address[key])
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '' && v !== BLANK);

/** The header's label/value pairs; the labels are the tenant's own ("Job Locations", "Position Type"). */
function headerFields($: CheerioAPI): Array<{ label: string; value: string }> {
  const text = (el: { text(): string }) => el.text().replace(/\s+/g, ' ').trim();
  return $('.iCIMS_JobHeaderTag')
    .toArray()
    .map((el) => ({
      label: text($(el).find('.iCIMS_JobHeaderField')),
      value: text($(el).find('.iCIMS_JobHeaderData')),
    }));
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  // A blank hiringOrganization prints as UNAVAILABLE too; the header's own field then names it.
  const company =
    generic.company === BLANK
      ? headerFields(cheerio.load(html)).find(({ label }) => /company|brand/i.test(label))?.value
      : generic.company;
  return {
    ...generic,
    company: company || undefined,
    description:
      generic.description ?? extractDescriptionSections(html, ['.iCIMS_InfoMsg_Job']) ?? undefined,
  };
}

// A closed posting answers 410 with the tenant's listing page, which carries no JobPosting
// (3 of 12 stored links on 2026-10-24).
function shouldSkipDetail(html: string): string | null {
  return readJobPostingsLd(cheerio.load(html)).length > 0 ? null : 'closed';
}

function parseLocation(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  const place = filled(addressOf($), ['addressLocality', 'addressRegion', 'addressCountry']);
  if (place.length > 1) return place.join(', ');
  // The header's own form ("US-Telework-Telework", "US-Remote"); "US-" is a bare country.
  const header = headerFields($)
    .find(({ label }) => /location/i.test(label))
    ?.value.replace(/-+$/, '');
  return header || place[0] || null;
}

// No tenant sets jobLocationType: remote is typed into the address ("Remote - US Or Canada") or a
// header field of the tenant's own naming ("Position Type: Remote"), so all are read as location text.
function parseWorkTypes(html: string): WorkType[] {
  const fromLd = parseWorkTypesJsonLd(html);
  if (fromLd.length > 0) return fromLd;
  const $ = cheerio.load(html);
  const text = [
    ...filled(addressOf($), ['streetAddress', 'addressLocality']),
    ...headerFields($).map(({ value }) => value),
  ].join(' | ');
  return workTypesOf(workTypeFromLocationText(text));
}

export const icimsHandler: SiteHandler = {
  name: 'icims',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseDetailPage,
  shouldSkipDetail,
  parseWorkTypes,
  parseLocation,
  detailSource: { kind: DETAIL_SOURCE.http },
};
