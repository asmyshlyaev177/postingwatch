import { withApplyQuestions } from './apply-questions.js';
import type { JobFacts } from './types.js';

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
