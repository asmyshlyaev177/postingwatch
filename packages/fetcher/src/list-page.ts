/**
 * The list page of a site: one tab, settled, read for its links through the
 * handler's hooks. Search handlers run it on the throwaway search browser.
 */

import CDP from 'chrome-remote-interface';
import path from 'node:path';
import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { withTimeout } from '@postingwatch/core/utils';
import { readBotWall, type BotWall } from './anti-bot/bot-bypass.js';
import { humanScroll, humanClickSelector, humanType } from './anti-bot/human-input.js';
import {
  handleBotChallenge,
  alertUserToChallenge,
  revealChallengeTab,
  solveChallengeWidget,
} from './anti-bot/challenge.js';
import { withSoundOn } from './anti-bot/sound.js';
import {
  getSearchProfileDir,
  isSearchBrowserOn,
  resolveCdpEndpoint,
  resolveSearchCdpEndpoint,
  setSearchProfileDir,
  shutdownSearchBrowser,
} from './cdp-endpoint.js';
import { interactiveExtractOf, type SiteHandler } from './handlers/types.js';
import { pageExtractor } from './page-extractor.js';
import { sleep } from './pool.js';
import { SearchBrowserGate } from './search-browser-gate.js';
import { waitForNetworkIdle, warmupScroll } from './page-wait.js';
import { installStealth } from './stealth.js';
import {
  EVALUATE_TIMEOUT_MS,
  clearSessionForUrl,
  closeTabKeepingBrowser,
  evaluateIsolated,
  openTab,
} from './tab.js';

export interface PageContent {
  text: string;
  html: string;
  /** Actual URL the browser landed on — may differ from the requested URL on auth redirects. */
  currentUrl: string;
  /** All unique absolute hrefs extracted from the scoped element. */
  links: string[];
  /** The bot wall the page landed on, if it did. */
  wall: BotWall | null;
}

// ── Search-profile rotation ──────────────────────────────────────────────────

const pickProfile = (pool: string[]): string => pool[Math.floor(Math.random() * pool.length)];

/**
 * Picks this run's aged profile, SEARCH browser only. One already on it is kept
 * as a warm reuse; anything else is shut down so the next launch takes the port.
 *
 * Call once per run (runAllSites). No-op when rotation is off.
 */
export async function rotateSearchProfile(): Promise<void> {
  const pool = config.searchProfileDirs;
  if (pool.length <= 1) return;

  const next = pickProfile(pool);
  if (isSearchBrowserOn(next)) {
    log(`[browser] search profile: reusing live ${path.basename(next)}`);
    return;
  }

  // Different profile (or nothing tracked yet): tear down whatever is on the
  // search port so the launch below binds our chosen profile.
  await shutdownSearchBrowser();
  setSearchProfileDir(next);
  log(`[browser] search profile for this run: ${path.basename(next)}`);
}

/**
 * Mid-run move to another pool profile once one has met its quota: closes the
 * instance so the next launch takes the port. False on a pool of one or fewer.
 */
async function switchToNextSearchProfile(): Promise<boolean> {
  const pool = config.searchProfileDirs;
  if (pool.length <= 1) return false;
  const others = pool.filter((d) => d !== getSearchProfileDir());
  const next = others.length > 0 ? pickProfile(others) : pool[0];
  await shutdownSearchBrowser();
  setSearchProfileDir(next);
  log(`[browser] search profile rotated mid-run to ${path.basename(next)}`);
  return true;
}

// ── Loading it ───────────────────────────────────────────────────────────────

// LinkedIn's rate limit answers 429, or 999 under parallel load, before moving the page on.
const WALL_STATUSES = new Set([429, 999]);

/** Statuses of the documents this tab loads from now on; call the result to stop listening. */
function watchDocumentStatuses(client: CDP.Client): { statuses: number[]; stop: () => void } {
  const statuses: number[] = [];
  const stop = client.Network.responseReceived(({ type, response }) => {
    if (type === 'Document') statuses.push(response.status);
  }) as unknown as () => void;
  return { statuses, stop };
}

// The raw headers arrive in their own event, which can trail the fetch's settling.
const REDIRECT_HEADERS_WAIT_MS = 1_000;

/**
 * Requests `url` from the page with redirects held, so the browser's own cookies and TLS
 * carry it; the page sees an opaque redirect, so the Location is read from CDP's raw headers.
 */
async function readRedirectInPage(client: CDP.Client, url: string): Promise<string | null> {
  const requestIds = new Set<string>();
  const locations = new Map<string, string>();
  const stopRequests = client.Network.requestWillBeSent(({ requestId, request }) => {
    if (request.url === url) requestIds.add(requestId);
  }) as unknown as () => void;
  const stopHeaders = client.Network.responseReceivedExtraInfo(({ requestId, headers }) => {
    const location = headers.location ?? headers.Location;
    if (location) locations.set(requestId, location);
  }) as unknown as () => void;
  const found = () => [...requestIds].map((id) => locations.get(id)).find(Boolean) ?? null;
  try {
    await withTimeout(
      client.Runtime.evaluate({
        expression: `fetch(${JSON.stringify(url)}, { redirect: 'manual', credentials: 'include' }).then(() => true, () => false)`,
        awaitPromise: true,
        returnByValue: true,
      }),
      EVALUATE_TIMEOUT_MS,
      'readRedirect',
    );
    for (let waited = 0; !found() && waited < REDIRECT_HEADERS_WAIT_MS; waited += 50) {
      await sleep(50);
    }
    return found();
  } finally {
    stopRequests();
    stopHeaders();
  }
}

async function isOnWall(
  client: CDP.Client,
  url: string,
  handler: SiteHandler | undefined,
  statuses: number[],
): Promise<boolean> {
  if (statuses.some((s) => WALL_STATUSES.has(s))) return true;
  const href = await withTimeout(
    client.Runtime.evaluate({ expression: 'location.href', returnByValue: true }),
    EVALUATE_TIMEOUT_MS,
    'location.href',
  ).then(
    (r) => String(r?.result?.value ?? ''),
    () => '',
  );
  return !!href && handler?.isAuthRedirect?.(href, url) === true;
}

/**
 * Navigates and waits for the load event, then for `startIdle`'s network idle. A landing
 * on the handler's wall is tried again after each of its `listWallRetryDelaysMs`.
 */
async function loadThroughWalls(
  client: CDP.Client,
  url: string,
  handler: SiteHandler | undefined,
  startIdle: () => Promise<unknown>,
): Promise<void> {
  const delays = handler?.listWallRetryDelaysMs ?? [];
  for (let attempt = 0; ; attempt++) {
    if (handler?.clearSessionBeforeFetch) await clearSessionForUrl(client, url);
    const documents = watchDocumentStatuses(client);
    // Before navigate, so no events are missed. A walled attempt's wait ends on its own timer.
    const idlePromise = startIdle();
    await client.Page.navigate({ url });
    // Heavy SPAs sometimes never fire `load` within 30s, so a timeout warns and
    // falls through to networkIdle + handler polling.
    await withTimeout(client.Page.loadEventFired(), 30_000, url).catch((err) => {
      log(
        `[browser] load event not fired for ${url}: ${err instanceof Error ? err.message : err} — continuing`,
        'warn',
      );
    });
    const delay = delays[attempt];
    const isWalled =
      delay !== undefined && (await isOnWall(client, url, handler, documents.statuses));
    documents.stop();
    if (!isWalled) {
      await idlePromise;
      return;
    }
    log(`[browser] ${url} landed on a wall: trying again in ${delay / 1000} s`, 'warn');
    await sleep(delay);
  }
}

// ── The list page ────────────────────────────────────────────────────────────

/**
 * Navigates (reusing an existing tab at the same origin+path), waits for the
 * page to settle, then extracts text + compact HTML from `selector`.
 *
 * An interactive list source runs Node-side against the live tab; without one,
 * links come from a plain `a[href]` walk.
 */
export async function extractPageContent(
  url: string,
  selector = 'body',
  waitMs = 1300,
  handler?: SiteHandler,
  onLinks?: (urls: string[]) => void,
): Promise<PageContent> {
  if (!handler?.useSearchBrowser) return readListPage(url, selector, waitMs, handler, onLinks);
  await searchGate.enter();
  try {
    return await readListPage(url, selector, waitMs, handler, onLinks);
  } finally {
    searchGate.leave();
  }
}

const searchGate = new SearchBrowserGate();

async function readListPage(
  url: string,
  selector: string,
  waitMs: number,
  handler: SiteHandler | undefined,
  onLinks: ((urls: string[]) => void) | undefined,
): Promise<PageContent> {
  const idleTimeoutMs = handler?.networkIdleTimeoutMs;
  const interactiveExtract = interactiveExtractOf(handler);
  // A hidden tab drops Input.dispatchMouseEvent, so real input must select the
  // tab, which raises the window. Synthetic events keep the run in the background.
  const realInput = handler?.humanInput ?? config.humanInput;
  // Search handlers use the throwaway browser; detail pages stay on the main one.
  // `let` because a rotation relaunches on the same port and finally must clean up.
  let { host, port } = handler?.useSearchBrowser
    ? await resolveSearchCdpEndpoint()
    : await resolveCdpEndpoint();

  // Never an open tab with the same path: the four Indeed searches share /jobs,
  // so one read another's results and closed the tab under its captcha solve.
  const { id: tabId, client } = await openTab(host, port, {
    // Foreground only for the search sweep's real input; anything else would
    // pull the window forward for a tab nobody is looking at.
    background: !(handler?.useSearchBrowser && realInput),
    label: `extractPageContent ${url}`,
  });
  // Mutable so ctx.rotateSearchProfile can swap the connection mid-sweep. A
  // non-search handler never rotates, so these stay pinned to the original.
  let activeClient = client;
  let activeTabId = tabId;
  try {
    const { Page, Network } = client;
    await Promise.all([Network.enable(), Page.enable()]);
    await installStealth(client);

    await loadThroughWalls(client, url, handler, () =>
      waitForNetworkIdle(client, waitMs, idleTimeoutMs),
    );
    await warmupScroll(client, handler?.humanInput ?? config.humanInput);
    await handleBotChallenge(client, {
      profile: handler?.useSearchBrowser ? 'search' : 'main',
      targetId: tabId,
    }).catch((err) => {
      log(
        `[browser] bot-challenge handler threw: ${err instanceof Error ? err.message : err}`,
        'warn',
      );
    });

    let links: string[] = [];

    const needsCtx = interactiveExtract || handler?.applyFilters;
    if (needsCtx) {
      const evaluate = async (expression: string) => {
        const r = await withTimeout(
          activeClient.Runtime.evaluate({ expression, returnByValue: true }),
          EVALUATE_TIMEOUT_MS,
          'ctx.evaluate',
        );
        return r?.result?.value;
      };
      const syntheticClick = async (selector: string) => {
        await evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);
      };
      const syntheticType = async (selector: string, text: string) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return false;
          el.focus();
          el.value = ${JSON.stringify(text)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`);
      };
      const ctx = {
        evaluate,
        sleep,
        waitMs,
        humanScroll: async (deltaY: number, selector?: string) => {
          if (!realInput) {
            const sel = selector ? JSON.stringify(selector) : 'null';
            await evaluate(`(() => {
              const sel = ${sel};
              const el = sel ? document.querySelector(sel) : null;
              if (el) el.scrollTop += ${deltaY};
              else window.scrollBy(0, ${deltaY});
            })()`);
            return;
          }
          await humanScroll(activeClient, { deltaY, selector });
        },
        humanClick: async (selector: string, index = 0) => {
          if (!realInput) {
            return (await evaluate(`(() => {
              const els = document.querySelectorAll(${JSON.stringify(selector)});
              const el = els[${index}];
              if (!el) return false;
              el.click();
              return true;
            })()`)) as boolean;
          }
          return humanClickSelector(activeClient, selector, index);
        },
        type: async (selector: string, text: string) => {
          if (!realInput) return syntheticType(selector, text);
          await humanType(activeClient, selector, text);
        },
        click: async (selector: string) => {
          if (!realInput) return syntheticClick(selector);
          const ok = await humanClickSelector(activeClient, selector);
          if (!ok) await syntheticClick(selector);
        },
        waitFor: async (selector: string, timeoutMs = 10_000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const found = await evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
            if (found) return true;
            await sleep(200);
          }
          return false;
        },
        alertChallenge: async (message: string) => {
          await alertUserToChallenge(activeClient, message);
        },
        withSoundOn: <T>(wait: () => Promise<T>) => withSoundOn(activeClient, wait),
        readRedirect: (target: string) => readRedirectInPage(activeClient, target),
        solveChallenge: () =>
          solveChallengeWidget({
            profile: handler?.useSearchBrowser ? 'search' : 'main',
            targetId: activeTabId,
          }),
        emitLinks: onLinks,
        // Search-browser path only: swap onto a different aged profile mid-sweep.
        rotateSearchProfile: handler?.useSearchBrowser
          ? async () => {
              // No-op, keeping the live connection, when there is no pool.
              if (config.searchProfileDirs.length <= 1) return;
              if (!(await searchGate.rotate(switchToNextSearchProfile))) return;
              await withTimeout(activeClient.close(), 5_000, 'rotate: close old client').catch(
                () => {},
              );
              // resolveSearchCdpEndpoint launches the just-selected profile.
              const ep = await resolveSearchCdpEndpoint();
              host = ep.host;
              port = ep.port;
              const fresh = await openTab(host, port, {
                background: !realInput,
                label: 'rotateSearchProfile',
                minTimeout: 500,
              });
              await Promise.all([fresh.client.Network.enable(), fresh.client.Page.enable()]);
              await installStealth(fresh.client);
              // Only a tab taking real input has to be the selected one.
              if (realInput) await fresh.client.Page.bringToFront().catch(() => {});
              activeClient = fresh.client;
              activeTabId = fresh.id;
            }
          : undefined,
      };
      // Only with real input, since selecting the tab raises the window. Without
      // it, synthetic events run and the lifecycle state is re-asserted.
      if (realInput) {
        await activeClient.Page.bringToFront().catch(() => {});
      } else {
        await activeClient.Page.setWebLifecycleState({ state: 'active' }).catch(() => {});
      }
      if (handler?.applyFilters) await handler.applyFilters(ctx);
      if (interactiveExtract) links = await interactiveExtract(ctx);
    }

    const value = await evaluateIsolated<Omit<PageContent, 'wall'>>(
      activeClient,
      `(${pageExtractor.toString()})(${JSON.stringify(selector)}, null, false, 40000)`,
    );
    if (!value) return { text: '', html: '', currentUrl: url, links, wall: null };
    if (interactiveExtract) value.links = links;
    const wall = await readBotWall(activeClient).catch(() => null);
    if (wall) log(`[browser] bot ${wall.kind} on ${value.currentUrl} (${wall.evidence})`, 'warn');
    if (wall?.kind === 'challenge') await revealChallengeTab(activeClient);
    return { ...value, wall };
  } finally {
    // The CURRENT connection, which a mid-sweep rotation may have replaced.
    await withTimeout(activeClient.close(), 5_000, 'client.close').catch(() => {});
    if (handler?.useSearchBrowser) {
      // Its own tab only: another site may be reading on this browser.
      await closeTabKeepingBrowser(host, port, activeTabId).catch((err: unknown) => {
        // Logged because tabs surviving a sweep is the visible symptom of this.
        log(
          `[browser] search-browser tab close failed: ${err instanceof Error ? err.message : String(err)}`,
          'warn',
        );
      });
    } else {
      await withTimeout(CDP.Close({ host, port, id: activeTabId }), 5_000, 'CDP.Close').catch(
        () => {},
      );
    }
  }
}
