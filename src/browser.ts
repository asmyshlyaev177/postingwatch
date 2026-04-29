/**
 * Connects to the user's existing Chrome/Brave via the Chrome DevTools Protocol.
 *
 * Start the browser with remote debugging enabled:
 *   google-chrome --remote-debugging-port=9222
 *   brave-browser  --remote-debugging-port=9222
 *
 * Because we attach to a real user browser session (cookies, profiles,
 * fingerprints intact) there are no automation flags and no bot detection.
 */

import CDP from 'chrome-remote-interface';
import { config } from './config.js';

const cdpUrl = new URL(config.chromeCdpUrl);
const CDP_HOST = cdpUrl.hostname;
const CDP_PORT = Number(cdpUrl.port) || 9222;

export interface Tab {
  id: string;
  url: string;
  title: string;
}

export interface PageContent {
  text: string;
  html: string;
}

/** List all open page tabs in the connected browser. */
export async function listTabs(): Promise<Tab[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const targets: any[] = await CDP.List({ host: CDP_HOST, port: CDP_PORT });
  return targets
    .filter((t) => t.type === 'page')
    .map((t) => ({ id: t.id as string, url: (t.url ?? '') as string, title: (t.title ?? '') as string }));
}

/** Open a new tab navigated to `url` and return its CDP target id. */
export async function openTab(url: string): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const target: any = await CDP.New({ host: CDP_HOST, port: CDP_PORT, url });
  return target.id as string;
}

/**
 * Navigate a tab to `url` (reusing an existing tab at the same origin+path),
 * wait for the page to settle, then extract text + compact HTML from `selector`.
 *
 * Keeping tabs open lets the browser maintain cookies/sessions between runs.
 */
export async function extractPageContent(
  url: string,
  selector = 'body',
  waitMs = 2000,
): Promise<PageContent> {
  const tabs = await listTabs();
  const target = new URL(url);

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
    tabId = await openTab(url);
    await sleep(waitMs + 1500);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client: any = await CDP({ host: CDP_HOST, port: CDP_PORT, target: tabId });
  try {
    const { Page, Runtime, Network } = client;
    await Promise.all([Network.enable(), Page.enable()]);

    if (match) {
      // Soft reload to pick up fresh content without losing session state
      await Promise.all([Page.reload({ ignoreCache: false }), Page.loadEventFired()]);
    } else {
      await Promise.all([Page.navigate({ url }), Page.loadEventFired()]);
    }

    await sleep(waitMs);

    const evalResult = await Runtime.evaluate({
      expression: `(${pageExtractor.toString()})(${JSON.stringify(selector)})`,
      returnByValue: true,
    });

    const value = evalResult?.result?.value as { text: string; html: string } | undefined;
    return value ?? { text: '', html: '' };
  } finally {
    await client.close();
  }
}

/** Self-contained function injected into the page context. */
function pageExtractor(selector: string): { text: string; html: string } {
  const el = document.querySelector(selector) ?? document.body;
  const clone = el.cloneNode(true) as Element;
  clone.querySelectorAll('script,style,noscript').forEach((n) => n.remove());
  return {
    text: (clone.textContent ?? '').replace(/\s{2,}/g, ' ').trim().slice(0, 40_000),
    html: clone.innerHTML.slice(0, 80_000),
  };
}

/**
 * Open `url` in a new temporary tab, wait for it to load, extract content
 * from `selector`, then close the tab.
 *
 * Used for fetching detail pages (e.g. individual job postings) without
 * keeping them in the persistent tab set.
 */
export async function fetchInTempTab(
  url: string,
  selector = 'body',
  waitMs = 2000,
): Promise<PageContent> {
  // Open a blank tab to get a target id, then navigate inside CDP
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const blankTarget: any = await CDP.New({ host: CDP_HOST, port: CDP_PORT });
  const tabId = blankTarget.id as string;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client: any = await CDP({ host: CDP_HOST, port: CDP_PORT, target: tabId });
  try {
    const { Page, Runtime, Network } = client;
    await Promise.all([Network.enable(), Page.enable()]);
    await Promise.all([Page.navigate({ url }), Page.loadEventFired()]);
    await sleep(waitMs);

    const evalResult = await Runtime.evaluate({
      expression: `(${pageExtractor.toString()})(${JSON.stringify(selector)})`,
      returnByValue: true,
    });

    const value = evalResult?.result?.value as PageContent | undefined;
    return value ?? { text: '', html: '' };
  } finally {
    await client.close();
    try { await CDP.Close({ host: CDP_HOST, port: CDP_PORT, id: tabId }); } catch { /* ignored */ }
  }
}

/** Close a tab by id. */
export async function closeTab(tabId: string): Promise<void> {
  await CDP.Close({ host: CDP_HOST, port: CDP_PORT, id: tabId });
}

/** Verify the browser is reachable. */
export async function isBrowserReachable(): Promise<boolean> {
  try {
    await CDP.List({ host: CDP_HOST, port: CDP_PORT });
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
