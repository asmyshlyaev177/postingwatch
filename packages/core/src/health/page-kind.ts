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
  // Under the classifier's own unhydrated-page floor nothing loaded to parse.
  if (page.botBlocked || page.textChars < config.relevanceMinChars) return 'unloaded';
  return page.descriptionChars < MIN_PARSED_DESCRIPTION_CHARS ? 'unparsed' : 'parsed';
}

export const isLoaded = (kind: PageKind): boolean => kind === 'unparsed' || kind === 'parsed';
