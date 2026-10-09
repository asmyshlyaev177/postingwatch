// Imports nothing: the dashboard bundles this file for its comment marker.

/** What starts a comment line in the job sites, and what Ctrl+/ puts in or takes out. */
export const COMMENT_MARKER = '//';

/** A job-sites line the fetcher walks past: blank, or a comment. */
export function isSkippedSiteLine(siteLine: string): boolean {
  const trimmed = siteLine.trim();
  return trimmed === '' || trimmed.startsWith(COMMENT_MARKER);
}

/** An http(s) address with nothing else on it. `new URL` takes a space in a path, so a
 *  note written after a URL would otherwise be walked as part of the address. */
export function isWebAddress(text: string): boolean {
  if (/\s/.test(text) || !URL.canParse(text)) return false;
  const { protocol } = new URL(text);
  return protocol === 'http:' || protocol === 'https:';
}

// Past this, a pasted page would make the 400 as long as the page.
const QUOTED_CHARS_MAX = 120;

/** A bad line as an error message quotes it, cut short. */
export const quoteLine = (text: string): string =>
  text.length > QUOTED_CHARS_MAX ? `${text.slice(0, QUOTED_CHARS_MAX)}…` : text;

export interface SiteLine {
  /** Counted from 1, as an editor counts. */
  number: number;
  text: string;
}

/** The lines that name a site, trimmed: every line that is not blank or a comment. */
export function getSiteLines(jobSites: string): SiteLine[] {
  return jobSites
    .split('\n')
    .flatMap((line, i) => (isSkippedSiteLine(line) ? [] : [{ number: i + 1, text: line.trim() }]));
}

/** The front page of a listed board, where a login starts; undefined for a site the lines leave out. */
export function siteFrontPage(site: string, jobSites: string): string | undefined {
  const address = getSiteLines(jobSites)
    .map((line) => line.text)
    .filter(isWebAddress)
    .find((text) => new URL(text).hostname === site);
  return address && `${new URL(address).origin}/`;
}
