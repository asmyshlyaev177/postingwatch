export interface ExtractContext {
  /** Evaluates a JS expression in the page, returns the result value. */
  evaluate: (expression: string) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
  /** Site-configured wait between actions. */
  waitMs: number;
}

export interface SiteHandler {
  /**
   * Self-contained function injected into the browser page context.
   * Must capture no external closures — it is serialized via .toString().
   * Return an array of absolute job URLs.
   */
  extractLinks?: () => string[];

  /**
   * Node-side async extraction for sites that require interaction (clicking,
   * scrolling, etc.) to reveal job links. Called after the page has loaded.
   */
  interactiveExtract?: (ctx: ExtractContext) => Promise<string[]>;

  /**
   * Called with the detail-page body HTML before LLM classification.
   * Return true to skip this job entirely. Handlers that need plain text
   * should derive it from `html` via cheerio so they can also scope checks
   * to specific selectors (avoiding false positives in description prose).
   */
  shouldSkipDetail?: (html: string) => boolean;

  /**
   * When true, the URLs returned by extractLinks/interactiveExtract are treated
   * as final entries. The scraper skips per-URL detail fetching and LLM
   * classification, and emits one Entry per unseen URL using `entryTitle`
   * for the notification text.
   */
  skipDetailFetch?: boolean;

  /** Title shown for entries produced when skipDetailFetch is set. */
  entryTitle?: (url: string) => string;
}
