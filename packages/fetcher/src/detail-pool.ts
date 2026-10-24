/**
 * Detail pages in parallel: `workers` tabs pulling from one URL queue, each
 * posting read in three bounded phases (load, challenge, extract) and judged
 * for a wall or an outage before its facts are handed on.
 */

import CDP from 'chrome-remote-interface';
import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { withTimeout } from '@postingwatch/core/utils';
import type { BotWallKind } from '@postingwatch/core/types';
import { readPageSignals } from './anti-bot/bot-bypass.js';
import { handleBotChallenge, revealChallengeTab } from './anti-bot/challenge.js';
import { resolveCdpEndpoint } from './cdp-endpoint.js';
import type { DetailProfile, SiteHandler } from './handlers/types.js';
import { waitForDetailContentDefault } from './handlers/wait-content.js';
import { pageExtractor } from './page-extractor.js';
import { judgePageAnswer } from './page-verdict.js';
import {
  CHALLENGE_PHASE_TIMEOUT_MS,
  EXTRACT_PHASE_TIMEOUT_MS,
  LOAD_PHASE_TIMEOUT_MS,
  PAGE_LOAD_TIMEOUT_MS,
  waitForDomStable,
  waitForNetworkIdle,
  warmupScroll,
} from './page-wait.js';
import { runPool, sleep } from './pool.js';
import { installStealth } from './stealth.js';
import type { CdpEndpoint } from './sidecar.js';
import {
  EVALUATE_TIMEOUT_MS,
  clearSessionForUrl,
  evaluateIsolated,
  listTargets,
  openTab,
  type Tab,
} from './tab.js';

/** A handler's detail fields, with the readiness poll every board gets unless it brings its own. */
export const detailProfileOf = (dh: SiteHandler): DetailProfile => ({
  networkIdleTimeoutMs: dh.networkIdleTimeoutMs,
  waitForDetailContent: dh.waitForDetailContent ?? waitForDetailContentDefault,
  humanInput: dh.humanInput,
  skipDetailNetworkIdle: dh.skipDetailNetworkIdle,
  clearSessionBeforeFetch: dh.clearSessionBeforeFetch,
  detailFetchRetries: dh.detailFetchRetries,
  detailHtmlRoot: dh.detailHtmlRoot,
});

/** What a detail fetch returns for one page, beside its text. */
export interface DetailMeta {
  title: string;
  date: string;
  resolvedUrl: string;
  botWall?: BotWallKind;
  retryReason?: string;
  html: string;
  networkIdleTimedOut?: boolean;
}

/** `false` stops the pool after the postings in flight. */
export type DetailCallback = (
  url: string,
  text: string,
  meta: DetailMeta,
) => Promise<boolean | void>;

export interface DetailPoolOptions {
  workers: number;
  waitMs: number;
  profile: DetailProfile;
}

/** Self-contained — injected into the page context. */
function pageMetaExtractor(): { title: string; date: string; resolvedUrl: string } {
  // ── Title ────────────────────────────────────────────────────────────────

  // document.title reads "Job Title - Company" more often than h1, which picks up
  // nav headings. og:title is sometimes boilerplate, so it comes last.
  const docTitle = document.title?.trim();
  const h1 = document.querySelector('h1')?.textContent?.trim();
  const ogTitle = document
    .querySelector('meta[property="og:title"]')
    ?.getAttribute('content')
    ?.trim();
  const title = h1 || docTitle || ogTitle || '';

  // ── Date ─────────────────────────────────────────────────────────────────
  let date = '';

  // 1. JSON-LD datePosted — most reliable (Greenhouse, Ashby, Lever).
  const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
  for (const script of scripts) {
    try {
      const raw: unknown = JSON.parse(script.textContent ?? '');
      const rawObj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
      const items: unknown[] = Array.isArray(raw)
        ? raw
        : Array.isArray(rawObj?.['@graph'])
          ? (rawObj['@graph'] as unknown[])
          : [raw];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const t = obj['@type'];
        if (t !== 'JobPosting' && !(Array.isArray(t) && (t as string[]).includes('JobPosting')))
          continue;
        if (typeof obj.datePosted === 'string') {
          date = obj.datePosted;
          break;
        }
      }
    } catch {
      // malformed JSON-LD — skip
    }
    if (date) break;
  }

  // 2. OpenGraph / standard meta tags
  if (!date) {
    const meta = document.querySelector(
      'meta[property="article:published_time"], meta[name="date"], meta[itemprop="datePosted"]',
    );
    date = meta?.getAttribute('content')?.trim() || '';
  }

  // 3. "Posted N days ago" / "Posted today" in the body text.
  if (!date) {
    const bodyText = document.body?.innerText ?? '';
    const match = bodyText.match(
      /posted:?\s+(today|yesterday|just\s+now|\d+\s+(?:hour|day|week|month)s?\s+ago|\d{1,2}\/\d{1,2}\/\d{2,4}|\w+\s+\d{1,2},?\s+\d{4})/i,
    );
    if (match) date = match[1];
  }

  return { title, date, resolvedUrl: window.location.href };
}

/** Self-contained — injected into the page context. Returns body (or `rootSelector`) HTML with
 *  scripts/styles stripped so handlers can run DOM selectors via cheerio. */
function htmlExtractor(maxChars: number, rootSelector: string | null): string {
  const root = (rootSelector && document.querySelector(rootSelector)) || document.body;
  const clone = root.cloneNode(true) as Element;
  // Lever and Jobvite embed their JobPosting data in <body>, not <head>.
  clone
    .querySelectorAll('script:not([type="application/ld+json"]),style,noscript,svg')
    .forEach((n) => n.remove());
  // <head> JSON-LD feeds parseDetailPage, and <title> recovers the document title
  // when hydration is partial. Small enough to keep while body scripts are stripped.
  const headJsonLd = [...document.head.querySelectorAll('script[type="application/ld+json"]')]
    .map((s) => s.outerHTML)
    .join('');
  const titleEl = document.head.querySelector('title');
  const titleHtml = titleEl ? titleEl.outerHTML : '';
  const ogTitleEl = document.head.querySelector('meta[property="og:title"]');
  const ogTitleHtml = ogTitleEl ? ogTitleEl.outerHTML : '';
  // outerHTML off <body>, so a root's own id and attributes stay selectable.
  const rootHtml = root === document.body ? clone.innerHTML : clone.outerHTML;
  return (titleHtml + ogTitleHtml + headJsonLd + (rootHtml ?? '')).slice(0, maxChars);
}

type Navigation = 'none' | 'sent' | 'answered';

/** Why a dropped tab's posting waits for the next fetch; once the page arrived, its read stands. */
function unreadReason(navigation: Navigation, lostTab: boolean): string | undefined {
  if (navigation === 'answered') return undefined;
  if (lostTab) return 'tab died';
  return navigation === 'sent' ? 'no answer' : 'tab stuck before the request';
}

const emptyMeta = (resolvedUrl = ''): DetailMeta => ({
  title: '',
  date: '',
  resolvedUrl,
  html: '',
});

interface LoadState {
  navigation: Navigation;
  navigationError?: string;
  networkIdleTimedOut: boolean;
}

interface PostingRead extends LoadState {
  text: string;
  meta: DetailMeta;
  /** Unretryable in this tab: the worker drops it and takes a fresh one. */
  isTabDead: boolean;
  hasLostTab: boolean;
}

async function loadPage(
  client: CDP.Client,
  url: string,
  { waitMs, profile }: DetailPoolOptions,
  state: LoadState,
): Promise<void> {
  const { Page } = client;
  if (profile.clearSessionBeforeFetch) await clearSessionForUrl(client, url);
  // Before navigate, so load-time requests are captured. skipNetworkIdle
  // handlers gate on waitForDetailContent: their beacons never go quiet.
  const idlePromise = profile.skipDetailNetworkIdle
    ? Promise.resolve({ timedOut: false })
    : waitForNetworkIdle(client, waitMs, profile.networkIdleTimeoutMs);
  // One deadline across both: whatever the commit spends, the load
  // event gets the rest of the phase rather than a fresh budget.
  const loadDeadline = Date.now() + PAGE_LOAD_TIMEOUT_MS;
  state.navigation = 'sent';
  ({ errorText: state.navigationError } = await withTimeout(
    Page.navigate({ url }),
    PAGE_LOAD_TIMEOUT_MS,
    `navigate ${url}`,
  ));
  state.navigation = 'answered';
  const loadLeft = Math.max(0, loadDeadline - Date.now());
  await withTimeout(Page.loadEventFired(), loadLeft, url).catch((err) => {
    log(
      `[browser]   forEachPageParallel: load event not fired for ${url}: ${err instanceof Error ? err.message : err} — continuing`,
      'warn',
    );
  });
  ({ timedOut: state.networkIdleTimedOut } = await idlePromise);
  if (!profile.skipDetailNetworkIdle) await waitForDomStable(client, url);
  await warmupScroll(client, profile.humanInput ?? config.humanInput);
}

async function clearChallenge(tab: Tab): Promise<void> {
  await handleBotChallenge(tab.client, { profile: 'main', targetId: tab.id }).catch((err) => {
    log(
      `[browser]   forEachPageParallel: bot-challenge handler threw: ${err instanceof Error ? err.message : err}`,
      'warn',
    );
  });
}

async function extractText(
  client: CDP.Client,
  url: string,
  waitForDetailContent: DetailProfile['waitForDetailContent'],
): Promise<string> {
  if (waitForDetailContent) {
    const evalFn = async (expression: string): Promise<unknown> => {
      const r = await withTimeout(
        client.Runtime.evaluate({ expression, returnByValue: true }),
        EVALUATE_TIMEOUT_MS,
        'waitForDetailContent evaluate',
      );
      return r?.result?.value;
    };
    await waitForDetailContent(evalFn).catch((err) => {
      log(
        `[browser]   waitForDetailContent failed for ${url}: ${err instanceof Error ? err.message : err}`,
        'error',
      );
    });
  }
  const value = await withTimeout(
    evaluateIsolated<{ text?: string }>(
      client,
      `(${pageExtractor.toString()})('body', null, true, ${config.maxExtractChars})`,
    ),
    5_000,
    'extract text',
  );
  return value?.text ?? '';
}

async function logOpenTargets({ host, port }: CdpEndpoint): Promise<void> {
  try {
    const targets = await listTargets(host, port);
    const pages = targets.filter((t) => t.type === 'page').map((t) => t.url);
    log(`[browser]   open page targets at failure: ${JSON.stringify(pages)}`, 'warn');
  } catch (err) {
    log(
      `[browser] CDP.List failed while diagnosing dead socket: ${err instanceof Error ? err.message : String(err)}`,
      'warn',
    );
  }
}

async function readPageMeta(
  client: CDP.Client,
  url: string,
  htmlRoot: string | undefined,
): Promise<DetailMeta> {
  const meta = emptyMeta();
  try {
    const extracted = await withTimeout(
      evaluateIsolated<{ title: string; date: string; resolvedUrl: string }>(
        client,
        `(${pageMetaExtractor.toString()})()`,
      ),
      3_000,
      'extract page meta',
    );
    if (extracted) Object.assign(meta, extracted);
  } catch (err) {
    log(
      `[browser] forEachPageParallel: meta extraction failed for ${url}: ${err instanceof Error ? err.message : String(err)}`,
      'debug',
    );
  }
  try {
    const html = await withTimeout(
      evaluateIsolated<string>(
        client,
        `(${htmlExtractor.toString()})(${config.maxExtractChars * 4}, ${JSON.stringify(htmlRoot ?? null)})`,
      ),
      5_000,
      'extract html',
    );
    meta.html = html ?? '';
  } catch (err) {
    log(
      `[browser] forEachPageParallel: html extraction failed for ${url}: ${err instanceof Error ? err.message : String(err)}`,
      'debug',
    );
  }
  return meta;
}

/** A wall or an outage is the page's verdict; only a healthy page has meta worth reading. */
async function judgePage(
  client: CDP.Client,
  url: string,
  navigationError: string | undefined,
  htmlRoot: string | undefined,
): Promise<DetailMeta> {
  const signals = await withTimeout(readPageSignals(client), 5_000, 'read page signals').catch(
    () => null,
  );
  const { wall, retryReason } = judgePageAnswer(signals, navigationError);
  if (wall) {
    log(`[browser]   Bot ${wall.kind} on ${url} (${wall.evidence}) — skipping`, 'warn');
    if (wall.kind === 'challenge') await revealChallengeTab(client);
    return { ...emptyMeta(url), botWall: wall.kind };
  }
  if (retryReason) return { ...emptyMeta(url), retryReason };
  return readPageMeta(client, url, htmlRoot);
}

async function attemptRead(
  tab: Tab,
  endpoint: CdpEndpoint,
  url: string,
  options: DetailPoolOptions,
): Promise<PostingRead> {
  const read: PostingRead = {
    text: '',
    meta: emptyMeta(),
    isTabDead: false,
    hasLostTab: false,
    navigation: 'none',
    networkIdleTimedOut: false,
  };
  try {
    await withTimeout(
      loadPage(tab.client, url, options, read),
      LOAD_PHASE_TIMEOUT_MS,
      `load ${url}`,
    );
    await withTimeout(clearChallenge(tab), CHALLENGE_PHASE_TIMEOUT_MS, `challenge ${url}`);
    read.text = await withTimeout(
      extractText(tab.client, url, options.profile.waitForDetailContent),
      EXTRACT_PHASE_TIMEOUT_MS,
      `extract ${url}`,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log(`[browser]   forEachPageParallel: failed for ${url}: ${msg}`, 'warn');
    // A phase over budget means the renderer went quiet for good; an
    // unsolved captcha returns inside its budget rather than blowing it.
    if (msg.startsWith('Timeout') && msg.endsWith(url)) read.isTabDead = true;
    if (/WebSocket is not open|readyState 3|Target closed/i.test(msg)) {
      read.isTabDead = true;
      read.hasLostTab = true;
      await logOpenTargets(endpoint);
    }
  }
  if (read.isTabDead) return read;
  read.meta = await judgePage(
    tab.client,
    url,
    read.navigationError,
    options.profile.detailHtmlRoot,
  );
  return read;
}

// A blank page or a challenge may clear on a second load; a block answers the same.
const isRetryable = ({ meta, text }: PostingRead): boolean =>
  meta.botWall ? meta.botWall === 'challenge' : text.trim().length === 0;

async function readPosting(
  tab: Tab,
  endpoint: CdpEndpoint,
  url: string,
  options: DetailPoolOptions,
): Promise<PostingRead> {
  // LinkedIn intermittently serves blank/challenge pages under load. A
  // dead CDP socket is not retryable and breaks out immediately.
  const maxAttempts = 1 + Math.max(0, options.profile.detailFetchRetries ?? 0);
  for (let attempt = 1; ; attempt++) {
    const read = await attemptRead(tab, endpoint, url, options);
    if (read.isTabDead || !isRetryable(read) || attempt === maxAttempts) return read;
    log(
      `[browser]   forEachPageParallel: ${url} came back ${read.meta.botWall ? `a bot ${read.meta.botWall}` : 'empty'} — retry ${attempt}/${maxAttempts - 1}`,
      'warn',
    );
    await sleep(500 + Math.floor(Math.random() * 500));
  }
}

async function openDetailTab({ host, port }: CdpEndpoint): Promise<Tab> {
  const tab = await openTab(host, port, { label: 'forEachPageParallel', stepTimeoutMs: 10_000 });
  try {
    const { Page, Network } = tab.client;
    await withTimeout(Promise.all([Network.enable(), Page.enable()]), 10_000, 'enable domains');
    await installStealth(tab.client);
    return tab;
  } catch (err) {
    await closeTab({ host, port }, tab);
    throw err;
  }
}

async function closeTab({ host, port }: CdpEndpoint, tab: Tab): Promise<void> {
  await withTimeout(tab.client.close(), 5_000, 'client.close').catch(() => {});
  await withTimeout(CDP.Close({ host, port, id: tab.id }), 5_000, 'CDP.Close').catch(() => {});
}

/** forEachPage over `workers` tabs pulling from a shared URL queue. */
export async function forEachPageParallel(
  urls: string[],
  options: DetailPoolOptions,
  callback: DetailCallback,
): Promise<void> {
  if (urls.length === 0) return;

  const endpoint = await resolveCdpEndpoint();
  // One tab per worker, kept across postings; a dead one is replaced on the next posting.
  const tabs = new Map<number, Tab>();

  // One posting's failure skips that posting — it must not kill the pool and
  // strand its tabs. Matches forEachDetailHttp/forEachDetailCached in scraper.ts.
  const deliver = async (
    ...args: Parameters<DetailCallback>
  ): Promise<boolean | void | undefined> => {
    try {
      return await callback(...args);
    } catch (err) {
      log(
        `[browser]   detail callback failed for ${args[0]}: ${err instanceof Error ? err.message : String(err)}`,
        'warn',
      );
    }
  };

  const tabOf = async (workerId: number): Promise<Tab> => {
    const open = tabs.get(workerId);
    if (open) return open;
    const tab = await openDetailTab(endpoint);
    tabs.set(workerId, tab);
    return tab;
  };

  const dropTab = async (workerId: number): Promise<void> => {
    const tab = tabs.get(workerId);
    tabs.delete(workerId);
    if (tab) await closeTab(endpoint, tab);
  };

  try {
    await runPool(urls, { concurrency: options.workers }, async (url, { workerId, left, stop }) => {
      const read = await readPosting(await tabOf(workerId), endpoint, url, options);
      const { text, meta, networkIdleTimedOut } = read;
      if (read.isTabDead) {
        // A dropped tab leaves the queue behind it, so the worker takes a fresh one
        // rather than stranding those URLs on the last worker standing.
        log(`[browser]   tab unusable — dropping it, ${left} URLs left`, 'warn');
        await deliver(url, '', {
          ...emptyMeta(url),
          networkIdleTimedOut,
          retryReason: unreadReason(read.navigation, read.hasLostTab),
        });
        await dropTab(workerId);
        return;
      }
      const cont = await deliver(url, text, { ...meta, networkIdleTimedOut });
      if (cont === false) stop();
    });
  } finally {
    await Promise.all([...tabs.keys()].map(dropTab));
  }
}
