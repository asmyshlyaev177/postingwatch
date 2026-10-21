// Imports nothing: the settings schema and the dashboard read it as well as the URL matcher.

/** Marks a BLACKLISTED_URLS entry as a regular expression, for what a * pattern cannot say. */
export const REGEX_ENTRY_PREFIX = 're:';

// Host and path of ordinary postings: a pattern matching any of them would drop whole fetches,
// e.g. re:/ or re:/(blog|news)* where an optional group was meant.
const JOB_LINKS = [
  'jobs.lever.co/acme/1',
  'boards.greenhouse.io/acme/jobs/123',
  'linkedin.com/jobs/view/123',
  'acme.com/careers/frontend-engineer',
];

export const isRegexEntry = (entry: string): boolean =>
  entry.trimStart().toLowerCase().startsWith(REGEX_ENTRY_PREFIX);

const patternOf = (entry: string): string => entry.trim().slice(REGEX_ENTRY_PREFIX.length).trim();

/** Why a `re:` entry cannot be used, or null for a usable one or any other entry. */
export function getRegexEntryProblem(entry: string): string | null {
  if (!isRegexEntry(entry)) return null;
  if (entry.includes('\n')) return `${entry}: holds a line break, which splits it in two`;
  if (!patternOf(entry)) return `${entry}: no pattern after ${REGEX_ENTRY_PREFIX}`;
  let regex: RegExp;
  try {
    regex = new RegExp(patternOf(entry), 'i');
  } catch (err) {
    return `${entry}: ${err instanceof Error ? err.message : String(err)}`;
  }
  const blocked = ['', ...JOB_LINKS].find((link) => regex.test(link));
  return blocked === undefined ? null : `${entry}: blocks job links, e.g. ${blocked || 'any'}`;
}

// The matcher asks once per link and entry; checking compiles the pattern and runs the probes.
const compiled = new Map<string, RegExp | null>();

/** The entry's pattern, case-insensitive, or null for an entry that is not a usable `re:` one. */
export function toEntryRegExp(entry: string): RegExp | null {
  if (!compiled.has(entry)) {
    const isUsable = isRegexEntry(entry) && !getRegexEntryProblem(entry);
    compiled.set(entry, isUsable ? new RegExp(patternOf(entry), 'i') : null);
  }
  return compiled.get(entry) ?? null;
}
