/**
 * Connects to the user's existing Chrome/Brave via the Chrome DevTools Protocol.
 *
 * Resolution order:
 *   1. Scan running processes for a NON-HEADLESS Chrome/Brave with
 *      --remote-debugging-port=N and connect to it.
 *   2. Fall back to CHROME_CDP_URL from .env — but only if it is not headless.
 *   3. Launch a new visible (non-headless) Brave/Chrome on CHROME_LAUNCH_PORT.
 *
 * Headless detection uses /json/version: if the Browser field contains
 * "Headless" we reject that endpoint and move to the next option.
 */

import CDP from 'chrome-remote-interface';
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { config } from './config.js';
import { looksLikeBotPage } from './bot-bypass.js';
import type { SiteHandler } from './handlers/types.js';

// ── Types ────────────────────────────────────────────────────────────────────

export interface Tab {
  id: string;
  url: string;
  title: string;
}

export interface PageContent {
  text: string;
  html: string;
  /** Actual URL the browser landed on — may differ from the requested URL on auth redirects. */
  currentUrl: string;
  /** All unique absolute hrefs extracted from the scoped element. */
  links: string[];
}

// ── CDP endpoint resolution ──────────────────────────────────────────────────

let resolvedHost = '';
let resolvedPort = 0;

/** Returns true when the CDP endpoint at host:port is a headless browser.
 *
 * Checks User-Agent (contains "HeadlessChrome") not Browser ("Chrome/x.y.z")
 * because --headless=new no longer adds "Headless" to the Browser string.
 */
async function isHeadless(host: string, port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://${host}:${port}/json/version`);
    const data = (await res.json()) as { 'User-Agent'?: string; Browser?: string };
    const ua = (data['User-Agent'] ?? '').toLowerCase();
    const browser = (data['Browser'] ?? '').toLowerCase();
    return ua.includes('headless') || browser.includes('headless');
  } catch {
    return false;
  }
}

/**
 * Scan running processes for a non-headless Chrome/Brave that already has
 * --remote-debugging-port=N set. Returns { host, port } or null.
 */
function findNonHeadlessCdpProcesses(): Array<{ host: string; port: number }> {
  try {
    const out = execSync('ps aux 2>/dev/null || true', { encoding: 'utf8' });
    const results: Array<{ host: string; port: number }> = [];

    for (const line of out.split('\n')) {
      if (!line.includes('--remote-debugging-port=')) continue;
      // Exclude renderer/gpu/utility subprocesses (they echo parent flags)
      if (
        line.includes('--type=renderer') ||
        line.includes('--type=gpu') ||
        line.includes('--type=utility')
      )
        continue;
      // Exclude headless instances
      if (line.includes('--headless')) continue;

      const match = line.match(/--remote-debugging-port=(\d+)/);
      if (match) {
        results.push({ host: '127.0.0.1', port: Number(match[1]) });
      }
    }
    return results;
  } catch {
    return [];
  }
}

async function resolveCdpEndpoint(): Promise<{ host: string; port: number }> {
  if (resolvedHost && resolvedPort) return { host: resolvedHost, port: resolvedPort };

  // 1. Auto-discover a non-headless browser from running processes
  for (const candidate of findNonHeadlessCdpProcesses()) {
    try {
      await CDP.List({ host: candidate.host, port: candidate.port });
      if (await isHeadless(candidate.host, candidate.port)) {
        console.log(`[browser] Skipping headless CDP at ${candidate.host}:${candidate.port}`);
        continue;
      }
      console.log(
        `[browser] Auto-detected visible browser CDP at ${candidate.host}:${candidate.port}`,
      );
      resolvedHost = candidate.host;
      resolvedPort = candidate.port;
      return candidate;
    } catch {
      // Not reachable yet — try next
    }
  }

  // 2. Try the configured URL (only if it is not headless)
  const cfgUrl = new URL(config.chromeCdpUrl);
  const cfgHost = cfgUrl.hostname;
  const cfgPort = Number(cfgUrl.port) || 9222;
  try {
    await CDP.List({ host: cfgHost, port: cfgPort });
    if (await isHeadless(cfgHost, cfgPort)) {
      console.log(`[browser] CHROME_CDP_URL (${cfgHost}:${cfgPort}) is headless — skipping`);
    } else {
      console.log(`[browser] Connected to CDP at ${cfgHost}:${cfgPort}`);
      resolvedHost = cfgHost;
      resolvedPort = cfgPort;
      return { host: cfgHost, port: cfgPort };
    }
  } catch {
    // Not reachable
  }

  // 3. Launch a new visible browser on the launch port (default 9223 to avoid
  //    conflicting with any existing headless Chrome on 9222)
  const launchPort = config.chromeLaunchPort;
  await launchVisibleBrowser(launchPort);
  resolvedHost = '127.0.0.1';
  resolvedPort = launchPort;
  return { host: resolvedHost, port: resolvedPort };
}

// ── Browser launch ────────────────────────────────────────────────────────────

// Prefer Chrome for automated tasks, fall back to Chromium
const BROWSER_CANDIDATES = [
  '/opt/google/chrome/chrome',
  'google-chrome',
  'google-chrome-stable',
  'chromium-browser',
  'chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

function findBrowserBinary(): string | null {
  for (const b of BROWSER_CANDIDATES) {
    try {
      if (b.startsWith('/')) {
        if (fs.existsSync(b)) return b;
      } else {
        execSync(`which ${b} 2>/dev/null`, { stdio: 'pipe' });
        return b;
      }
    } catch {
      // not found
    }
  }
  return null;
}

async function launchVisibleBrowser(port: number): Promise<void> {
  const binary = findBrowserBinary();
  if (!binary) {
    throw new Error(
      'No Chrome browser found. Install Chrome, then retry.\n' +
        `  Or start it manually: google-chrome --remote-debugging-port=${port}`,
    );
  }

  console.log(`[browser] Launching visible browser: ${binary} --remote-debugging-port=${port}`);

  // Inherit the full display environment so Chrome can open a visible window
  const env: Record<string, string> = { ...(process.env as Record<string, string>) };

  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${config.chromeUserDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--no-sandbox',
    '--disable-setuid-sandbox',
  ];

  // On Wayland, Chrome needs the ozone platform hint; fall back to X11
  if (process.env.WAYLAND_DISPLAY) {
    args.push('--ozone-platform=wayland');
  } else if (process.env.DISPLAY) {
    args.push('--ozone-platform=x11');
  }

  args.push('about:blank');

  const child = spawn(binary, args, { detached: true, stdio: 'ignore', env });
  child.unref();

  // Wait up to 20 s for CDP to become reachable and confirm non-headless
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await sleep(1000);
    try {
      await CDP.List({ host: '127.0.0.1', port });
      if (!(await isHeadless('127.0.0.1', port))) {
        console.log(`[browser] Browser is ready on port ${port}`);
        return;
      }
    } catch {
      // still starting
    }
  }
  throw new Error(`Browser launched but CDP not reachable on port ${port} after 20 s`);
}

// ── Public API ────────────────────────────────────────────────────────────────

/** List all open page tabs in the connected browser. */
export async function listTabs(): Promise<Tab[]> {
  const { host, port } = await resolveCdpEndpoint();
  const targets: CDP.Target[] = await CDP.List({ host, port });
  return targets
    .filter((t) => t.type === 'page')
    .map((t) => ({
      id: t.id as string,
      url: (t.url ?? '') as string,
      title: (t.title ?? '') as string,
    }));
}

/**
 * Navigate a tab to `url` (reusing an existing tab at the same origin+path),
 * wait for the page to settle, then extract text + compact HTML from `selector`.
 *
 * `handler` is an optional per-site handler. If it provides `interactiveExtract`,
 * that runs on the Node side (for click-based extraction). If it provides
 * `extractLinks`, that is injected into the page context. Otherwise the default
 * `a[href]` walk is used.
 */
export async function extractPageContent(
  url: string,
  selector = 'body',
  waitMs = 1300,
  handler?: SiteHandler,
): Promise<PageContent> {
  const { host, port } = await resolveCdpEndpoint();
  const tabs = await listTabs();
  const target = new URL(url);

  // Reuse an existing tab at the same origin+path if available, otherwise open new.
  const match = tabs.find((t) => {
    try {
      const tu = new URL(t.url);
      return tu.origin === target.origin && tu.pathname === target.pathname;
    } catch {
      return false;
    }
  });

  let tabId: string;
  if (match) {
    tabId = match.id;
  } else {
    const newTarget: CDP.Target = await CDP.New({ host, port });
    tabId = newTarget.id;
  }

  let client: CDP.Client;
  try {
    client = await CDP({ host, port, target: tabId });
  } catch {
    // Tab may have been closed since we listed it (race with CDP.Close) — open a fresh one
    const newTarget: CDP.Target = await CDP.New({ host, port });
    tabId = newTarget.id;
    client = await CDP({ host, port, target: tabId });
  }
  try {
    const { Page, Runtime, Network } = client;
    await Promise.all([Network.enable(), Page.enable()]);

    // Set up network-idle tracking before navigate so no events are missed.
    const idlePromise = waitForNetworkIdle(client, waitMs);
    await Page.navigate({ url });
    // LinkedIn (and other heavy SPAs) sometimes never fire `load` within 30s.
    // Treat the timeout as a warning and fall through to networkIdle + handler polling.
    await withTimeout(Page.loadEventFired(), 30_000, url).catch((err) => {
      console.warn(
        `[browser] load event not fired for ${url}: ${err instanceof Error ? err.message : err} — continuing`,
      );
    });
    await idlePromise;

    let links: string[] = [];

    if (handler?.interactiveExtract) {
      const ctx = {
        evaluate: async (expression: string) => {
          const r = await Runtime.evaluate({ expression, returnByValue: true });
          return r?.result?.value;
        },
        sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
        waitMs,
      };
      links = await handler.interactiveExtract(ctx);
    }

    const extractLinksStr =
      !handler?.interactiveExtract && handler?.extractLinks
        ? handler.extractLinks.toString()
        : 'null';
    const evalResult = await Runtime.evaluate({
      expression: `(${pageExtractor.toString()})(${JSON.stringify(selector)}, ${extractLinksStr})`,
      returnByValue: true,
    });

    const value = evalResult?.result?.value as PageContent | undefined;
    if (!value) return { text: '', html: '', currentUrl: url, links };
    if (handler?.interactiveExtract) value.links = links;
    return value;
  } finally {
    await withTimeout(client.close(), 5_000, 'client.close').catch(() => {});
    await withTimeout(CDP.Close({ host, port, id: tabId }), 5_000, 'CDP.Close').catch(() => {});
  }
}

/**
 * Open `url` in a new temporary tab, extract content, then close the tab.
 * Used for detail pages (e.g. individual job postings).
 */
/**
 * Navigate a list of URLs one by one in a single reusable tab, returning the
 * resolved URL (after redirects) for each. The tab is closed when done.
 */
export async function resolveUrlsInTab(
  urls: string[],
  waitMs = 1500,
  onResolved?: (original: string, resolved: string) => void,
): Promise<Map<string, string>> {
  const results = new Map<string, string>();
  if (urls.length === 0) return results;

  const { host, port } = await resolveCdpEndpoint();

  const blankTarget: CDP.Target = await withTimeout(CDP.New({ host, port }), 10_000, 'CDP.New');
  const tabId = blankTarget.id;

  const client: CDP.Client = await withTimeout(
    CDP({ host, port, target: tabId }),
    10_000,
    'CDP connect',
  );
  try {
    const { Page, Runtime, Network } = client;
    await withTimeout(Promise.all([Network.enable(), Page.enable()]), 10_000, 'enable domains');

    for (const url of urls) {
      try {
        await Page.navigate({ url });
        await withTimeout(Page.loadEventFired(), 30_000, url).catch((err) => {
          console.warn(
            `[browser]   resolveUrlsInTab: load event not fired for ${url}: ${err instanceof Error ? err.message : err} — continuing`,
          );
        });
        await sleep(waitMs);
        const result = await withTimeout(
          Runtime.evaluate({ expression: 'window.location.href', returnByValue: true }),
          5_000,
          'get location',
        );
        const resolved = (result?.result?.value as string | undefined) ?? url;
        results.set(url, resolved);
        onResolved?.(url, resolved);
      } catch (err) {
        results.set(url, url);
        console.warn(
          `[browser]   resolveUrlsInTab: failed for ${url}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  } finally {
    await withTimeout(client.close(), 5_000, 'client.close').catch(() => {});
    await withTimeout(CDP.Close({ host, port, id: tabId }), 5_000, 'CDP.Close').catch(() => {});
  }

  return results;
}

/**
 * Open a single reusable tab and call `callback` with the extracted text for
 * each URL in sequence. The tab is closed when all URLs are processed.
 * Return false from the callback to stop early.
 */
export async function forEachPage(
  urls: string[],
  waitMs: number,
  callback: (
    url: string,
    text: string,
    meta: {
      title: string;
      date: string;
      resolvedUrl: string;
      botBlocked: boolean;
      html: string;
    },
  ) => Promise<boolean | void>,
): Promise<void> {
  if (urls.length === 0) return;

  const { host, port } = await resolveCdpEndpoint();

  const blankTarget: CDP.Target = await withTimeout(CDP.New({ host, port }), 10_000, 'CDP.New');
  const tabId = blankTarget.id;

  const client: CDP.Client = await withTimeout(
    CDP({ host, port, target: tabId }),
    10_000,
    'CDP connect',
  );
  try {
    const { Page, Runtime, Network } = client;
    await withTimeout(Promise.all([Network.enable(), Page.enable()]), 10_000, 'enable domains');

    for (const url of urls) {
      let text = '';
      try {
        await Page.navigate({ url });
        await withTimeout(Page.loadEventFired(), 30_000, url).catch((err) => {
          console.warn(
            `[browser]   forEachPage: load event not fired for ${url}: ${err instanceof Error ? err.message : err} — continuing`,
          );
        });
        await waitForNetworkIdle(client, waitMs);

        const result = await withTimeout(
          Runtime.evaluate({
            expression: `(${textExtractor.toString()})(${config.ollama.maxExtractChars})`,
            returnByValue: true,
          }),
          5_000,
          'extract text',
        );
        text = (result?.result?.value as string | undefined) ?? '';
      } catch (err) {
        console.warn(
          `[browser]   forEachPage: failed for ${url}:`,
          err instanceof Error ? err.message : err,
        );
      }

      let meta: {
        title: string;
        date: string;
        resolvedUrl: string;
        botBlocked: boolean;
        html: string;
      } = { title: '', date: '', resolvedUrl: '', botBlocked: false, html: '' };

      if (looksLikeBotPage(text)) {
        console.warn(`[browser]   Bot challenge detected on ${url} — skipping`);
        meta = { title: '', date: '', resolvedUrl: url, botBlocked: true, html: '' };
      } else {
        try {
          const metaResult = await withTimeout(
            Runtime.evaluate({
              expression: `(${pageMetaExtractor.toString()})()`,
              returnByValue: true,
            }),
            3_000,
            'extract page meta',
          );
          const extracted = metaResult?.result?.value as
            | { title: string; date: string; resolvedUrl: string }
            | undefined;
          if (extracted) meta = { ...extracted, botBlocked: false, html: '' };
        } catch {
          // non-fatal
        }
        try {
          const htmlResult = await withTimeout(
            Runtime.evaluate({
              expression: `(${htmlExtractor.toString()})(${config.ollama.maxExtractChars * 4})`,
              returnByValue: true,
            }),
            5_000,
            'extract html',
          );
          meta.html = (htmlResult?.result?.value as string | undefined) ?? '';
        } catch {
          // non-fatal
        }
      }

      const cont = await callback(url, text, meta);
      if (cont === false) break;
    }
  } finally {
    await withTimeout(client.close(), 5_000, 'client.close').catch(() => {});
    await withTimeout(CDP.Close({ host, port, id: tabId }), 5_000, 'CDP.Close').catch(() => {});
  }
}

/** Self-contained — injected into the page context to extract title and posted date from meta/structured data. */
function pageMetaExtractor(): { title: string; date: string; resolvedUrl: string } {
  // ── Title ────────────────────────────────────────────────────────────────
  // document.title is tried first — it's usually formatted as "Job Title - Company"
  // and is more reliable than h1, which can pick up nav or site-level headings.
  // og:title is a fallback since some sites set it to a generic marketing phrase.
  const docTitle = document.title?.trim();
  const h1 = document.querySelector('h1')?.textContent?.trim();
  const ogTitle = document
    .querySelector('meta[property="og:title"]')
    ?.getAttribute('content')
    ?.trim();
  const title = h1 || docTitle || ogTitle || '';

  // ── Date ─────────────────────────────────────────────────────────────────
  let date = '';

  // 1. JSON-LD datePosted (most reliable — Greenhouse, Ashby, Lever, etc.)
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

  // 3. "Posted N days ago" / "Posted today" text patterns in the page body
  if (!date) {
    const bodyText = document.body?.innerText ?? '';
    const match = bodyText.match(
      /posted:?\s+(today|yesterday|just\s+now|\d+\s+(?:hour|day|week|month)s?\s+ago|\d{1,2}\/\d{1,2}\/\d{2,4}|\w+\s+\d{1,2},?\s+\d{4})/i,
    );
    if (match) date = match[1];
  }

  return { title, date, resolvedUrl: window.location.href };
}

/** Self-contained — injected into the page context for text extraction. */
function textExtractor(maxChars: number): string {
  const clone = document.body.cloneNode(true) as Element;
  // Remove chrome + application forms — they flood the token budget with noise
  clone
    .querySelectorAll(
      'script,style,noscript,nav,footer,header,form,select,option,input,textarea,label,svg,img',
    )
    .forEach((n) => n.remove());
  return (clone.textContent ?? '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxChars);
}

/** Self-contained — injected into the page context. Returns body HTML with
 *  scripts/styles stripped so handlers can run DOM selectors via cheerio. */
function htmlExtractor(maxChars: number): string {
  const clone = document.body.cloneNode(true) as Element;
  clone.querySelectorAll('script,style,noscript,svg').forEach((n) => n.remove());
  return (clone.innerHTML ?? '').slice(0, maxChars);
}

/**
 * Like forEachPage but opens `workers` tabs in parallel, each pulling from a
 * shared URL queue. Faster when fetching many detail pages per site.
 */
export async function forEachPageParallel(
  urls: string[],
  workers: number,
  waitMs: number,
  callback: (
    url: string,
    text: string,
    meta: {
      title: string;
      date: string;
      resolvedUrl: string;
      botBlocked: boolean;
      html: string;
    },
  ) => Promise<boolean | void>,
): Promise<void> {
  if (urls.length === 0) return;

  const { host, port } = await resolveCdpEndpoint();
  const queue = [...urls];
  let abort = false;

  async function runTab(): Promise<void> {
    const blankTarget: CDP.Target = await withTimeout(CDP.New({ host, port }), 10_000, 'CDP.New');
    const tabId = blankTarget.id;
    const client: CDP.Client = await withTimeout(
      CDP({ host, port, target: tabId }),
      10_000,
      'CDP connect',
    );
    try {
      const { Page, Runtime, Network } = client;
      await withTimeout(Promise.all([Network.enable(), Page.enable()]), 10_000, 'enable domains');

      while (queue.length > 0 && !abort) {
        const url = queue.shift()!;
        let text = '';
        let socketDead = false;
        try {
          await Page.navigate({ url });
          await withTimeout(Page.loadEventFired(), 30_000, url).catch((err) => {
            console.warn(
              `[browser]   forEachPageParallel: load event not fired for ${url}: ${err instanceof Error ? err.message : err} — continuing`,
            );
          });
          await waitForNetworkIdle(client, waitMs);
          const result = await withTimeout(
            Runtime.evaluate({
              expression: `(${textExtractor.toString()})(${config.ollama.maxExtractChars})`,
              returnByValue: true,
            }),
            5_000,
            'extract text',
          );
          text = (result?.result?.value as string | undefined) ?? '';
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[browser]   forEachPageParallel: failed for ${url}: ${msg}`);
          if (/WebSocket is not open|readyState 3|Target closed/i.test(msg)) {
            socketDead = true;
            // Diagnostic: list current targets so we can tell if Chrome process-swapped
            // the page to a different origin (the usual cause of CDP socket death).
            try {
              const targets = await CDP.List({ host, port });
              const pages = targets.filter((t) => t.type === 'page').map((t) => t.url);
              console.warn(`[browser]   open page targets at failure: ${JSON.stringify(pages)}`);
            } catch {
              // ignore
            }
          }
        }

        if (socketDead) {
          console.warn(`[browser]   CDP socket closed — exiting worker, ${queue.length} URLs left`);
          await callback(url, '', {
            title: '',
            date: '',
            resolvedUrl: url,
            botBlocked: false,
            html: '',
          });
          break;
        }

        let meta: {
          title: string;
          date: string;
          resolvedUrl: string;
          botBlocked: boolean;
          html: string;
        } = { title: '', date: '', resolvedUrl: '', botBlocked: false, html: '' };
        if (looksLikeBotPage(text)) {
          console.warn(`[browser]   Bot challenge detected on ${url} — skipping`);
          meta = { title: '', date: '', resolvedUrl: url, botBlocked: true, html: '' };
        } else {
          try {
            const metaResult = await withTimeout(
              Runtime.evaluate({
                expression: `(${pageMetaExtractor.toString()})()`,
                returnByValue: true,
              }),
              3_000,
              'extract page meta',
            );
            const extracted = metaResult?.result?.value as
              | { title: string; date: string; resolvedUrl: string }
              | undefined;
            if (extracted) meta = { ...extracted, botBlocked: false, html: '' };
          } catch {
            // non-fatal
          }
          try {
            const htmlResult = await withTimeout(
              Runtime.evaluate({
                expression: `(${htmlExtractor.toString()})(${config.ollama.maxExtractChars * 4})`,
                returnByValue: true,
              }),
              5_000,
              'extract html',
            );
            meta.html = (htmlResult?.result?.value as string | undefined) ?? '';
          } catch {
            // non-fatal
          }
        }

        const cont = await callback(url, text, meta);
        if (cont === false) abort = true;
      }
    } finally {
      await withTimeout(client.close(), 5_000, 'client.close').catch(() => {});
      await withTimeout(CDP.Close({ host, port, id: tabId }), 5_000, 'CDP.Close').catch(() => {});
    }
  }

  await Promise.all(Array.from({ length: Math.min(workers, urls.length) }, runTab));
}

/**
 * Close all open tabs, leaving one blank tab so the browser stays open.
 * Call this before each scrape cycle to avoid tab accumulation.
 */
export async function closeAllTabs(): Promise<void> {
  const { host, port } = await resolveCdpEndpoint();
  const targets: CDP.Target[] = await CDP.List({ host, port });
  const pages = targets.filter((t) => t.type === 'page');

  // Open a fresh blank tab first so the browser has at least one tab and won't close
  await withTimeout(CDP.New({ host, port }), 10_000, 'open blank tab');

  // Close all pre-existing tabs
  await Promise.allSettled(
    pages.map((t) =>
      withTimeout(CDP.Close({ host, port, id: t.id as string }), 5_000, 'close tab'),
    ),
  );
}

/** Verify the browser is reachable (attempts launch if needed). */
export async function isBrowserReachable(): Promise<boolean> {
  try {
    await resolveCdpEndpoint();
    return true;
  } catch {
    return false;
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Self-contained — injected into the page context, no closure captures. */
function pageExtractor(
  selector: string,
  customExtractLinks: (() => string[]) | null,
): {
  text: string;
  html: string;
  currentUrl: string;
  links: string[];
} {
  const el = document.querySelector(selector) ?? document.body;
  const clone = el.cloneNode(true) as Element;
  clone.querySelectorAll('script,style,noscript').forEach((n) => n.remove());

  const links = customExtractLinks
    ? customExtractLinks()
    : [...el.querySelectorAll('a[href]')]
        .map((a) => (a as HTMLAnchorElement).href)
        .filter((href) => href.startsWith('http'))
        .filter((href, i, arr) => arr.indexOf(href) === i)
        .slice(0, 500);

  return {
    text: (clone.textContent ?? '')
      .replace(/\s{2,}/g, ' ')
      .trim()
      .slice(0, 40_000),
    html: clone.innerHTML,
    currentUrl: window.location.href,
    links,
  };
}

/**
 * Wait until no network requests have been in-flight for `idleMs` milliseconds,
 * or until `timeoutMs` elapses. Tracks requests by ID via CDP Network events so
 * there is no counter drift from duplicate or out-of-order events.
 *
 * Call this BEFORE Page.navigate so no events are missed; it resolves once the
 * network has gone quiet after navigation completes.
 */
function waitForNetworkIdle(client: CDP.Client, idleMs = 500, timeoutMs = 8_000): Promise<void> {
  const pending = new Set<string>();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let resolved = false;

  return new Promise<void>((resolve) => {
    const done = () => {
      if (resolved) return;
      resolved = true;
      cleanup();
      resolve();
    };

    const scheduleIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = pending.size === 0 ? setTimeout(done, idleMs) : null;
    };

    // blob: = Service/Web Worker inline scripts — never emit loadingFinished.
    // chrome-extension: = injected extension scripts — irrelevant to page idle state.
    const onRequest = ({
      requestId,
      request,
    }: {
      requestId: string;
      request?: { url?: string };
    }) => {
      const url = request?.url ?? '';
      if (url.startsWith('blob:') || url.startsWith('chrome-extension:')) return;
      pending.add(requestId);
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    const onFinished = ({ requestId }: { requestId: string }) => {
      pending.delete(requestId);
      scheduleIdle();
    };

    const timeoutId = setTimeout(() => {
      console.warn(
        `[browser] waitForNetworkIdle: timed out after ${timeoutMs}ms (${pending.size} pending)`,
      );
      done();
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timeoutId);
      if (idleTimer) clearTimeout(idleTimer);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const em = client as any;
      em.removeListener('Network.requestWillBeSent', onRequest);
      em.removeListener('Network.loadingFinished', onFinished);
      em.removeListener('Network.loadingFailed', onFinished);
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const em = client as any;
    em.on('Network.requestWillBeSent', onRequest);
    em.on('Network.loadingFinished', onFinished);
    em.on('Network.loadingFailed', onFinished);

    scheduleIdle(); // resolve immediately if already idle
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    sleep(ms).then(() => {
      throw new Error(`Timeout after ${ms}ms: ${label}`);
    }),
  ]);
}
