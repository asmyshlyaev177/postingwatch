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
   * Called with the full detail-page text before LLM classification.
   * Return true to skip this job entirely.
   */
  shouldSkipDetail?: (pageText: string) => boolean;
}
