import type { ParsedField } from '@jobbot/core/health/handler-health';
import type { WorkType } from '@jobbot/core/types';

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

export interface SiteHandler {
  /** Its file's name: logs and site health report a markup change per handler. */
  name: string;

  /**
   * Fields every posting page of the board shows. A loaded page missing one logs a
   * warning, and 8 such pages over 2 runs flag markup drift in site health.
   */
  requiredFields?: readonly ParsedField[];

  /**
   * Rewrite the raw `site.url` from the job sites before navigation, for handlers
   * that build their target at run time (Google injects `after:<today −
   * MAX_AGE_DAYS>`). Auth/bot checks compare the landed URL against this one.
   */
  resolveUrl?: (url: string) => string;

  /**
   * Runs inside the page, serialized via .toString() — must capture no external
   * closures. Returns absolute job URLs.
   */
  extractLinks?: () => string[];

  /**
   * Node-side list extractor; its result replaces the browser-extracted links.
   * `pageUrl` is where navigation landed, for resolving relative hrefs.
   */
  parseListPageLinks?: (html: string, pageUrl?: string) => string[];

  /** For sites needing clicks or scrolling to reveal links. Runs after load. */
  interactiveExtract?: (ctx: ExtractContext) => Promise<string[]>;

  /**
   * For sites whose filters live in the DOM rather than the URL. Runs after
   * navigation, before interactiveExtract / parseListPageLinks.
   */
  applyFilters?: (ctx: ExtractContext) => Promise<void>;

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
   * Every arrangement the posting offers ("Onsite or remote" is two): none in config.workTypes
   * drops the job, none found defers to workTypeSkipUnknown. Prefer a site's own badge (ladder
   * in CLAUDE.md); `url` serves a handler answering from its payload.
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
   * Treat extracted URLs as final entries: no detail fetch, no classification,
   * one Entry per unseen URL titled by `entryTitle`.
   */
  skipDetailFetch?: boolean;

  entryTitle?: (url: string) => string;

  /**
   * Called with the landed and requested URLs. Return true for login walls the
   * generic detectBlockedPage heuristics miss, such as a silent redirect home.
   */
  isAuthRedirect?: (currentUrl: string, requestedUrl: string) => boolean;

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
   * Stream links via ctx.emitLinks instead of returning them at once, so detail
   * fetching of earlier boards overlaps the sweep of later ones. Only meaningful
   * with interactiveExtract.
   */
  streamListLinks?: boolean;

  /**
   * Node-side list source: returns job URLs with no browser at all, for sources
   * that publish JSON (the ATS vendor boards). Replaces navigation entirely, so
   * a handler declaring it never loads `site.url`.
   */
  fetchListLinks?: () => Promise<string[]>;

  /**
   * Serve a detail page's content from what the list call already returned, so
   * no per-job request is made. Null falls through to a normal fetch.
   */
  fetchDetailContent?: (url: string) => Promise<{ html: string; text: string } | null>;

  /**
   * Fetch detail pages over plain HTTPS instead of CDP — for sites serving full
   * job content server-rendered. No cookies, no CDP overhead, no ban risk; all
   * the HTML-based hooks work unchanged.
   */
  httpFetchDetail?: boolean;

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
}
