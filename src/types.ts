export interface SiteConfig {
  /** Unique key derived from the filename (e.g. "linkedin-jobs") */
  key: string;
  /** Human-readable name from frontmatter */
  name: string;
  /** Page URL to open */
  url: string;
  /** Whether this site is active */
  enabled: boolean;
  /**
   * Optional CSS selector to scope the content sent to the browser extractor.
   * Defaults to "body".
   */
  selector?: string;
  /**
   * How long (ms) to wait after navigation before extracting content.
   * Useful for SPAs that need render time.
   */
  waitMs?: number;
}

export interface Entry {
  /** Stable, unique identifier for de-duplication */
  id: string;
  title?: string;
  url?: string;
  description?: string;
  [key: string]: unknown;
}

export interface SiteResult {
  site: SiteConfig;
  newEntries: Entry[];
  error?: string;
  /** Set when the site redirected to a login/auth page instead of serving content. */
  authRequired?: boolean;
  /** Set when the site is behind a bot/CAPTCHA challenge that could not be bypassed. */
  botBlocked?: boolean;
  /** The URL the browser actually landed on (may differ from site.url on auth redirect). */
  landedUrl?: string;
}

/** Shape of the JSON file persisted in the data/ directory */
export interface SeenStore {
  /** Global flat set of seen keys: full URL when available, else "siteKey:entryId" */
  seen: string[];
}
