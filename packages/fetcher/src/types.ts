import type { SiteConfig } from '@postingwatch/core/types';
import type { PageParse } from './handler-health.js';

/** What one site's fetch produced. Classification happens later, in the API. */
export interface FetchResult {
  site: SiteConfig;
  /** Postings handed to the API this run. */
  submitted: number;
  error?: string;
  /** Set when the site redirected to a login/auth page instead of serving content. */
  authRequired?: boolean;
  /** Set when the site is behind a bot/CAPTCHA challenge that could not be bypassed. */
  botBlocked?: boolean;
  /** The URL the browser actually landed on (may differ from site.url on auth redirect). */
  landedUrl?: string;
  /**
   * Summed across batches, feeding site-health.ts. Absent for status-only sites
   * and runs that never reached link parsing.
   */
  linkStats?: { links: number; jobLinks: number };
  /** Each loaded detail page as its handler read it, feeding handler-health.ts. */
  parses?: PageParse[];
}
