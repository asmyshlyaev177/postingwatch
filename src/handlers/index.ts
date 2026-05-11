import type { SiteHandler } from './types.js';
import { linkedinSearchHandler } from './linkedin.js';
import { wttjHandler } from './welcometothejungle.js';

const registry: Array<{ match: (url: string) => boolean; handler: SiteHandler }> = [
  {
    match: (url) => url.includes('linkedin.com/jobs/search-results'),
    handler: linkedinSearchHandler,
  },
  {
    match: (url) => url.includes('welcometothejungle.com'),
    handler: wttjHandler,
  },
];

export function getHandler(url: string): SiteHandler | null {
  return registry.find((entry) => entry.match(url))?.handler ?? null;
}

export type { SiteHandler };
