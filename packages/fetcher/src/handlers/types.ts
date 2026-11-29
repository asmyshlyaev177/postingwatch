import type { ParsedField } from '@postingwatch/core/health/handler-health';
import type { JobFacts, WorkType } from '@postingwatch/core/types';

export interface ExtractContext {
  evaluate: (expression: string) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
  /** Site-configured wait between actions. */
  waitMs: number;
  /** Type into an input/textarea and dispatch input+change events. */
  type: (selector: string, text: string) => Promise<void>;
  click: (selector: string) => Promise<void>;
  /** False on timeout. */
  waitFor: (selector: string, timeoutMs?: number) => Promise<boolean>;
  /** Wheel burst with jittered ticks. Positive deltaY scrolls down. */
  humanScroll: (deltaY: number, selector?: string) => Promise<void>;
  /**
   * Curved cursor move plus a real mousedown/mouseup pair, scrolling the element
   * into view first. False if it wasn't found or had zero size.
   */
  humanClick: (selector: string, index?: number) => Promise<boolean>;
  /**
   * Front the tab and notify for a challenge hit mid-sweep. handleBotChallenge
   * only fires on the initial navigation; later boards notify through this.
   */
  alertChallenge: (message: string) => Promise<void>;
  /** Sound on in the tab's browser while `wait` runs: wrap a challenge's solve and wait in it. */
  withSoundOn: <T>(wait: () => Promise<T>) => Promise<T>;
  /** The Location of the redirect `url` answers when the page requests it, with its cookies; null if none. */
  readRedirect: (url: string) => Promise<string | null>;
  /**
   * Click the captcha widget through SeleniumBase, BOT_BYPASS_MODE=auto only.
   * True means it clicked, not that the wall lifted — check that yourself.
   */
  solveChallenge?: () => Promise<boolean>;
  /**
   * Emit job URLs mid-extraction so detail fetching starts before the sweep ends.
   * A streaming handler must still return the full aggregated list.
   */
  emitLinks?: (urls: string[]) => void;
  /**
   * Swap the search browser onto another pool profile, capping queries per
   * profile. A no-op without a pool, so it is safe to call blind.
   */
  rotateSearchProfile?: () => Promise<void>;
}

export const LIST_SOURCE = {
  /** Navigate to `site.url` and read the served HTML through `parseListPageLinks`. */
  page: 'page',
  /** Navigate, then drive the page (clicks, scrolling, several boards) for its links. */
  interactive: 'interactive',
  /** No browser at all: the source publishes its list (the ATS vendor JSON, the JobTech search API). */
  feed: 'feed',
} as const;

export type ListSource =
  | { kind: typeof LIST_SOURCE.page }
  | {
      kind: typeof LIST_SOURCE.interactive;
      extract: (ctx: ExtractContext) => Promise<string[]>;
      /**
       * Links go out through ctx.emitLinks as each result page is read, so detail
       * fetching of earlier pages overlaps the sweep of later ones. The return
       * value must still be the full list: it is what vouches for a blocked landing.
       */
      isStreaming?: boolean;
    }
  | {
      kind: typeof LIST_SOURCE.feed;
      /** `url` is the job-site line, resolved: a source like platsbanken's search API is its query. */
      fetchLinks: (url: string) => Promise<string[]>;
    };

export const DETAIL_SOURCE = {
  /** A tab in the main browser, under the handler's readiness profile. */
  browser: 'browser',
  /**
   * Plain HTTPS, for boards serving the whole posting server-rendered: no cookies,
   * no CDP overhead, no ban risk, and every HTML hook works unchanged.
   */
  http: 'http',
  /** The list call already carried the posting, so the handler hands over its facts. */
  cached: 'cached',
  /** The links are final: no fetch, no classification, one entry per unseen URL. */
  none: 'none',
} as const;

/** What a `cached` source knows of a posting; `text` is the fingerprint the classifier reads. */
export type CachedPosting = Pick<JobFacts, 'text'> &
  Partial<
    Pick<JobFacts, 'title' | 'company' | 'posted' | 'description' | 'location' | 'workTypes'>
  >;

export type DetailSource =
  | { kind: typeof DETAIL_SOURCE.browser }
  | { kind: typeof DETAIL_SOURCE.http }
  | {
      kind: typeof DETAIL_SOURCE.cached;
      /** Null for a URL the list call did not carry; nothing is fetched for it. */
      read: (url: string) => Promise<CachedPosting | null>;
    }
  | { kind: typeof DETAIL_SOURCE.none; entryTitle: (url: string) => string };

export interface SiteHandler {
  /** Its file's name: logs and site health report a markup change per handler. */
  name: string;

  /**
   * Fields every posting page of the board shows. A loaded page missing one logs a
   * warning, and 8 such pages over 2 runs flag markup drift in site health.
   */
  requiredFields?: readonly ParsedField[];

  /** Fields site health does not watch, since a page without one says nothing of the markup: the
   *  board never shows them, or shows them only on the postings it copies from some boards. */
  unwatchedFields?: readonly ParsedField[];

  /**
   * Rewrite the raw `site.url` from the job sites before navigation, for handlers
   * that build their target at run time (Google injects `after:<today −
   * MAX_AGE_DAYS>`). Auth/bot checks compare the landed URL against this one.
   */
  resolveUrl?: (url: string) => string;

  /**
   * Where the job links come from; omitted is the served list page. A handler
   * declares one source and the scraper runs it, never guessing from other hooks.
   */
  listSource?: ListSource;

  /**
   * Node-side list extractor for the `page` source, unit-testable against a saved
   * fixture. `pageUrl` is where navigation landed, for resolving relative hrefs.
   */
  parseListPageLinks?: (html: string, pageUrl?: string) => string[];

  /**
   * For sites whose filters live in the DOM rather than the URL. Runs after
   * navigation, before the list source reads the page.
   */
  applyFilters?: (ctx: ExtractContext) => Promise<void>;

  /** How a listed posting's content is read; omitted is a browser tab. */
  detailSource?: DetailSource;

  /**
   * Node-side detail parser, unit-testable against saved fixtures. Preferred
   * over the browser-side pageMetaExtractor when present.
   */
  parseDetailPage?: (
    html: string,
    url?: string,
  ) => { title?: string; company?: string; date?: string; description?: string };

  /**
   * A short reason skips the job before classification, null keeps it. It reaches
   * the dashboard badge, so name the trigger ("142 applicants"), not the outcome.
   */
  shouldSkipDetail?: (html: string) => string | null;

  /**
   * Every arrangement the posting offers ("Onsite or remote" is two); none found defers to
   * workTypeSkipUnknown. Prefer a site's own badge; `url` serves a handler reading its payload.
   */
  parseWorkTypes?: (html: string, url?: string) => WorkType[];

  /**
   * A match against config.excludedLocations drops the entry. Null means
   * unknown, and the entry is kept.
   */
  parseLocation?: (html: string, url?: string) => string | null;

  /**
   * Treat an undetectable work type as a mismatch. For sites that always display
   * the arrangement (LinkedIn), where a missing indicator is suspicious.
   */
  workTypeSkipUnknown?: boolean;

  /**
   * Called with the landed and requested URLs. Return true for login walls the
   * generic detectBlockedPage heuristics miss, such as a silent redirect home.
   */
  isAuthRedirect?: (currentUrl: string, requestedUrl: string) => boolean;

  /**
   * Waits before each new try of a list page that landed on a wall (`isAuthRedirect`, or a 429
   * or 999 answer), on a wiped session where the handler wipes it. None: a wall ends the site.
   */
  listWallRetryDelaysMs?: readonly number[];

  /**
   * LinkedIn keeps long-poll connections open past render, so the default 8s
   * fires before the description body hydrates.
   */
  networkIdleTimeoutMs?: number;

  /**
   * Poll until real content renders, for SPAs that ship chrome before the body.
   * Omitting it gets `waitForDetailContentDefault` ([wait-content.ts](./wait-content.ts)).
   */
  waitForDetailContent?: (evaluate: (expression: string) => Promise<unknown>) => Promise<void>;

  /**
   * Force human-like input regardless of the global HUMAN_INPUT setting, for
   * sites with strict bot detection while the rest of the run stays fast.
   */
  humanInput?: boolean;

  /**
   * Sites that throttle concurrent requests from one session need 1 — levels.fyi
   * silently drops /v1/job/<id> calls when several tabs open at once.
   */
  maxFetchWorkers?: number;

  /** Its JOB_SITES entries are read one after another, each holding one SCRAPE_WORKERS slot. */
  serialEntries?: boolean;

  /**
   * Run the list-page navigation on the throwaway search profile
   * (config.searchUserDataDir) so search-engine sweeps never touch the user's
   * logged-in account. Detail pages still use the main browser.
   */
  useSearchBrowser?: boolean;

  /**
   * Skip the generic text-phrase auth/error heuristics for this list page.
   * Aggregators (Google) carry job-snippet text and chrome ("join to apply")
   * that false-positive them. The cross-origin redirect and bot checks still run.
   */
  skipTextBlockCheck?: boolean;

  /**
   * For aggregators spanning many boards: fetch each detail URL with the profile
   * of the handler matching IT. Unset, the list handler's profile is used.
   */
  perDomainDetailFetch?: boolean;

  /**
   * Drop the network-idle and dom-stable waits, leaving `waitForDetailContent`
   * as the only readiness gate. For sites whose beacons never go quiet.
   */
  skipDetailNetworkIdle?: boolean;

  /**
   * Clear cookies + storage for the target's domain before each navigation, for
   * guest scrapes that get fingerprinted. Never set it on a handler needing a session.
   */
  clearSessionBeforeFetch?: boolean;

  /**
   * Retries for a detail page returning empty or bot-blocked (0 = one attempt),
   * for sites that intermittently serve blank/challenge pages under load
   * (LinkedIn). Browser detail-fetch path only.
   */
  detailFetchRetries?: number;

  /**
   * The element the browser keeps as a posting's HTML instead of `<body>`, for a board whose
   * chrome before the posting outgrows the extract cap. Unmatched falls back to `<body>`.
   */
  detailHtmlRoot?: string;
}

export const PAGE_LIST_SOURCE: ListSource = { kind: LIST_SOURCE.page };
export const BROWSER_DETAIL_SOURCE: DetailSource = { kind: DETAIL_SOURCE.browser };

export const listSourceOf = (handler: SiteHandler): ListSource =>
  handler.listSource ?? PAGE_LIST_SOURCE;
export const detailSourceOf = (handler: SiteHandler): DetailSource =>
  handler.detailSource ?? BROWSER_DETAIL_SOURCE;

/** The interactive extractor a handler drives its list page with, if it has one. */
export const interactiveExtractOf = (
  handler: SiteHandler | undefined,
): ((ctx: ExtractContext) => Promise<string[]>) | undefined => {
  const source = handler?.listSource;
  return source?.kind === LIST_SOURCE.interactive ? source.extract : undefined;
};

/** The handler fields the browser detail pool reads, so a caller passes one object and not ten flags. */
export type DetailProfile = Pick<
  SiteHandler,
  | 'networkIdleTimeoutMs'
  | 'waitForDetailContent'
  | 'humanInput'
  | 'skipDetailNetworkIdle'
  | 'clearSessionBeforeFetch'
  | 'detailFetchRetries'
  | 'detailHtmlRoot'
>;
