import { withApplyQuestions } from './apply-questions.js';
import { MIN_PARSED_DESCRIPTION_CHARS } from './health/page-kind.js';
import { GENERIC_HANDLER, type JobFacts } from './types.js';

/**
 * The board's fields the model is shown. Not its location: boards list one place for a role the
 * text opens worldwide (Reddit, "any country in which we have a physical presence"; 2026-10-20).
 */
export type ListingFields = Pick<JobFacts, 'title' | 'company' | 'workTypes'>;

function listingLines({ title, company, workTypes }: ListingFields): string[] {
  const fields: [string, string | undefined][] = [
    ['Title', title],
    ['Company', company],
    ['Work type', workTypes?.join(', ')],
  ];
  return fields.flatMap(([name, value]) => (value?.trim() ? [`${name}: ${value.trim()}`] : []));
}

/** The text the main model reads: the board's fields, the apply form, then the posting the length cap trims. */
export function postingModelText(
  text: string,
  listing: ListingFields,
  applyQuestions?: JobFacts['applyQuestions'],
): string {
  const posting = withApplyQuestions(text, applyQuestions);
  const lines = listingLines(listing);
  return lines.length ? ['JOB BOARD LISTING', ...lines, '', posting].join('\n') : posting;
}

/** The parsed description, or null when the page gave too little to be one. */
export function parsedDescription(facts: JobFacts): string | null {
  const description = facts.description ?? '';
  return description.length >= MIN_PARSED_DESCRIPTION_CHARS ? description : null;
}

export const isGenericPage = (facts: JobFacts): boolean => facts.handler === GENERIC_HANDLER;

/** A generic page's names are untrustworthy, and a source with no title field (Telegram) gives none. */
export const isUnnamedPosting = (facts: JobFacts): boolean =>
  isGenericPage(facts) || !facts.title?.trim();

/** Where the posting text the gates read came from; `lang-input[src=…]` in the log. */
export type PostingSource = 'description' | 'pageText';

/** The posting alone: the language check, the pre-screen and the main model read it. */
export interface PostingInput {
  source: PostingSource;
  text: string;
}

/** Pure. What the gates read: a board's parsed description, else the page text. */
export function pickPostingInput(facts: JobFacts): PostingInput {
  // A careers site's JSON-LD description is often one paragraph with no work type or city (./CLAUDE.md).
  if (isGenericPage(facts)) return { source: 'pageText', text: facts.text };
  // The parsed description excludes site chrome (nav, sidebar, country lists)
  // that dilutes the signal and wastes LLM context; full page text is fallback.
  const description = parsedDescription(facts);
  if (description) return { source: 'description', text: description };
  return { source: 'pageText', text: facts.text };
}
