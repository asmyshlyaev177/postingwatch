// No store imports: the fetcher reads a page's kind as it parses, with no database open.
import { config } from '../config.js';

/** Below this a description is unparsed: the classifier reads page text instead. */
export const MIN_PARSED_DESCRIPTION_CHARS = 200;

/**
 * How a stored posting's page read. `status`: vouched for, never parsed.
 * `unloaded`: a wall, shell or not-found page, site health's matter, not the handler's.
 */
export type PageKind = 'status' | 'unloaded' | 'unparsed' | 'parsed';

interface PageShape {
  statusOnly: boolean;
  botBlocked: boolean;
  textChars: number;
  descriptionChars: number;
}

export function pageKindOf(page: PageShape): PageKind {
  if (page.statusOnly) return 'status';
  if (page.botBlocked) return 'unloaded';
  // A parsed description is the posting, as the classifier treats it, however sparse the page.
  if (page.descriptionChars >= MIN_PARSED_DESCRIPTION_CHARS) return 'parsed';
  // Under the classifier's own unhydrated-page floor nothing loaded to parse.
  return page.textChars < config.relevanceMinChars ? 'unloaded' : 'unparsed';
}

export const isLoaded = (kind: PageKind): boolean => kind === 'unparsed' || kind === 'parsed';
