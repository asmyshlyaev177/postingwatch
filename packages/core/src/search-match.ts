// No imports: settings-schema, the handlers and the dashboard's forms share the one list.

/** How the search keywords combine: any one of the titles matches, or every one is required. */
export const SEARCH_MATCHES = ['any', 'all'] as const;
export type SearchMatch = (typeof SEARCH_MATCHES)[number];

export const DEFAULT_SEARCH_MATCH: SearchMatch = 'any';

export const toSearchMatch = (value: string | undefined): SearchMatch =>
  SEARCH_MATCHES.find((match) => match === value?.trim().toLowerCase()) ?? DEFAULT_SEARCH_MATCH;

/** What a board is searched for: each title on its own, or all of them as one search. */
export function searchQueries(keywords: readonly string[], match: SearchMatch): string[] {
  const titles = keywords.map((k) => k.trim()).filter(Boolean);
  if (match === 'any' || titles.length === 0) return titles;
  return [titles.join(' ')];
}

// Titles spell these closed, spaced or hyphenated ("Frontend", "Front End", "Front-End"); each reads as one word.
const COMPOUNDS: ReadonlyArray<readonly [string, string]> = [
  ['front', 'end'],
  ['back', 'end'],
  ['full', 'stack'],
];
const COMPOUND_RES = COMPOUNDS.map(
  ([head, tail]) => new RegExp(`\\b(${head})[\\s-]*(${tail})\\b`, 'gi'),
);
const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** A keyword and, when it is a compound written closed, its spaced spelling: "Frontend" → "Front End". */
export function compoundSpellings(keyword: string): string[] {
  const pair = COMPOUNDS.find(([head, tail]) => keyword.toLowerCase() === head + tail);
  return pair ? [keyword, pair.map(capitalize).join(' ')] : [keyword];
}

/** Every compound in `text` written closed, its letters kept: "Front-End" → "FrontEnd". */
export function closeCompounds(text: string): string {
  return COMPOUND_RES.reduce((out, re) => out.replace(re, '$1$2'), text);
}

// A short title word sits inside others ("QA" in "Qatar", "PM" in "RPM"), so it counts only whole.
const WHOLE_WORD_MAX_LENGTH = 3;
const wholeWord = (word: string): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?(?![\\p{L}\\p{N}])`,
    'u',
  );

/** Whether a title holds the search keywords as the match asks: one of them, or every one. */
export function matchesSearchTitle(
  title: string,
  keywords: readonly string[],
  match: SearchMatch,
): boolean {
  const titles = keywords.map((k) => closeCompounds(k.trim().toLowerCase())).filter(Boolean);
  if (titles.length === 0) return false;
  const text = closeCompounds(title.toLowerCase());
  const holds = (keyword: string) =>
    keyword.length <= WHOLE_WORD_MAX_LENGTH
      ? wholeWord(keyword).test(text)
      : text.includes(keyword);
  return match === 'all' ? titles.every(holds) : titles.some(holds);
}
