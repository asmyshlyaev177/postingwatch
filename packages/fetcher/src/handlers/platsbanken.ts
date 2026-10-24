import { z } from 'zod';
import type { WorkType } from '@postingwatch/core/types';
import { descriptionMarkdown } from './detail-page.js';
import { DETAIL_SOURCE, LIST_SOURCE, type CachedPosting, type SiteHandler } from './types.js';

/**
 * Sweden's Platsbanken, read through Arbetsförmedlingen's open JobTech search API: the site is an
 * SPA, so the job-site line is the API query and the search payload is the posting.
 */

const POSTING_PAGE = 'https://arbetsformedlingen.se/platsbanken/annonser/';
const LIST_TIMEOUT_MS = 30_000;

// The employer's own field, set on 26 of 100 developer postings (2026-10-24). The hit carries no
// remote flag: `remote=true` is a phrase match, which passed 4 on-site postings in 34.
const WORKPLACE_MODEL = new Map<string, WorkType>([
  ['Distansarbete', 'remote'],
  ['Hybridarbete', 'hybrid'],
  ['Arbete på plats', 'on-site'],
]);

const optionalText = z.string().nullish();
const labelled = z.object({ label: optionalText }).nullish();
const hitSchema = z.object({
  id: z.string().min(1),
  headline: z.string(),
  employer: z.object({ name: optionalText }).nullish(),
  publication_date: optionalText,
  description: z.object({ text: optionalText, text_formatted: optionalText }).nullish(),
  workplace_address: z
    .object({ municipality: optionalText, region: optionalText, country: optionalText })
    .nullish(),
  working_hours_type: labelled,
  employment_type: labelled,
  workplace_model: labelled,
});
type Hit = z.infer<typeof hitSchema>;
const searchSchema = z.object({ hits: z.array(z.unknown()) });

/** Postings by URL, per job-site line, so a line's next fetch replaces its own and no other's. */
const postingsByLine = new Map<string, Map<string, CachedPosting>>();

/** The HTML copy keeps headings and lists; the plain one is the fallback, a paragraph a line. */
function descriptionOf(hit: Hit): string {
  const formatted = descriptionMarkdown(hit.description?.text_formatted ?? '');
  if (formatted) return formatted;
  return (hit.description?.text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n\n');
}

function postingOf(hit: Hit): CachedPosting {
  const company = hit.employer?.name ?? '';
  const place = hit.workplace_address;
  const location = [place?.municipality, place?.region, place?.country].filter(Boolean).join(', ');
  const workType = WORKPLACE_MODEL.get(hit.workplace_model?.label ?? '');
  const terms = [hit.working_hours_type?.label, hit.employment_type?.label].filter(Boolean);
  const description = descriptionOf(hit);
  const header = [
    hit.headline,
    company,
    location,
    terms.join(', '),
    workType && `Workplace: ${workType}`,
  ]
    .filter(Boolean)
    .join(' — ');
  const posting: CachedPosting = {
    text: `${header}\n\n${description}`.trim(),
    title: hit.headline,
    description,
  };
  if (company) posting.company = company;
  if (hit.publication_date) posting.posted = hit.publication_date;
  if (location) posting.location = location;
  if (workType) posting.workTypes = [workType];
  return posting;
}

async function fetchListLinks(lineUrl: string): Promise<string[]> {
  const res = await fetch(lineUrl, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`JobTech search answered ${res.status}`);
  const { hits } = searchSchema.parse(await res.json());
  const postings = new Map<string, CachedPosting>();
  for (const raw of hits) {
    const hit = hitSchema.safeParse(raw);
    if (hit.success)
      postings.set(POSTING_PAGE + encodeURIComponent(hit.data.id), postingOf(hit.data));
  }
  postingsByLine.set(lineUrl, postings);
  return [...postings.keys()];
}

async function readCachedPosting(url: string): Promise<CachedPosting | null> {
  for (const postings of postingsByLine.values()) {
    const posting = postings.get(url);
    if (posting) return posting;
  }
  return null;
}

export const platsbankenHandler: SiteHandler = {
  name: 'platsbanken',
  requiredFields: ['company', 'posted', 'description'],
  listSource: { kind: LIST_SOURCE.feed, fetchLinks: fetchListLinks },
  detailSource: { kind: DETAIL_SOURCE.cached, read: readCachedPosting },
};
