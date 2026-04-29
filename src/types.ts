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
   * Full markdown body — passed verbatim to Ollama as scraping instructions.
   * The model is told to return a JSON array of entries.
   */
  instructions: string;
  /**
   * Optional CSS selector to scope the content sent to Ollama.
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
  /** The URL the browser actually landed on (may differ from site.url on auth redirect). */
  landedUrl?: string;
}

/** Shape of the JSON file persisted in DATA_DIR */
export interface SeenStore {
  /** Global flat set of seen keys: full URL when available, else "siteKey:entryId" */
  seen: string[];
}
