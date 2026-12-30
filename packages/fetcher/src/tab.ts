/**
 * One tab's lifecycle over CDP: opening it in the background, the isolated
 * world its reads run in, clearing a site's session, and the per-browser reset.
 */

import CDP from 'chrome-remote-interface';
import pRetry from 'p-retry';
import { log } from '@postingwatch/core/debug';
import { withTimeout } from '@postingwatch/core/utils';
import { sleep } from './pool.js';

const CDP_LIST_TIMEOUT_MS = 10_000;

// Brave sends every connection the same 1.6 MB protocol description, so one fetch serves the process and a
// failed one is retried by the next connection. The cost it saved is in CLAUDE.md, "One connection".
let protocol: Promise<CDP.Protocol> | null = null;

/** Connects to the target, or to the browser itself without one: the library would then pick the first tab
 *  listed, and one closing meanwhile answers 500 (39 of 150 connects, 2026-12-29). */
export async function connectCdp(options: {
  host: string;
  port: number;
  target?: string;
}): Promise<CDP.Client> {
  protocol ??= CDP.Protocol({ host: options.host, port: options.port }).catch((err: unknown) => {
    protocol = null;
    throw err;
  });
  const descriptor = await protocol;
  const target =
    options.target ?? `/devtools/browser/${await readBrowserId(options.host, options.port)}`;
  return CDP({ ...options, target, protocol: descriptor });
}

/**
 * Every /json/list read. Node's HTTP client carries no default timeout, so a
 * browser that accepts the socket and answers nothing hangs whoever asked.
 */
export const listTargets = (host: string, port: number): Promise<CDP.Target[]> =>
  withTimeout(CDP.List({ host, port }), CDP_LIST_TIMEOUT_MS, `CDP.List ${host}:${port}`);

const readVersion = (host: string, port: number): Promise<CDP.VersionResult> =>
  withTimeout(CDP.Version({ host, port }), CDP_LIST_TIMEOUT_MS, `CDP.Version ${host}:${port}`);

/** A browser's own id, new at each launch: the end of its debugger URL. */
export async function readBrowserId(host: string, port: number): Promise<string> {
  const { webSocketDebuggerUrl } = await readVersion(host, port);
  return webSocketDebuggerUrl.split('/').at(-1) ?? '';
}

// A renderer stuck in a loop answers no CDP evaluate at all. Generous, because
// every caller that needs a tighter bound already wraps this in its own.
export const EVALUATE_TIMEOUT_MS = 10_000;

// ── Isolated-world evaluation ─────────────────────────────────────────────────

// One world per document: context ids restart in each renderer process, so a world kept
// across a cross-site navigation named a frame of the next page (see CLAUDE.md).
const isolatedWorlds = new WeakMap<CDP.Client, { loaderId: string; contextId: number }>();

// A redirect between the frame-tree read and the call can still hand over a stale id, so the
// expression refuses every frame but the top one, and the call retries in a fresh world.
const NOT_TOP_FRAME = 'postingwatch: not the top frame';
const inTopFrame = (expression: string): string =>
  `(() => { if (window !== window.top) throw new Error('${NOT_TOP_FRAME}'); return (${expression}); })()`;

async function getIsolatedContextId(client: CDP.Client): Promise<number | null> {
  try {
    const { frameTree } = await client.Page.getFrameTree();
    const { id: frameId, loaderId } = frameTree.frame;
    const cached = isolatedWorlds.get(client);
    if (cached && cached.loaderId === loaderId) return cached.contextId;
    const { executionContextId } = await client.Page.createIsolatedWorld({
      frameId,
      worldName: 'jb_iso',
    });
    isolatedWorlds.set(client, { loaderId, contextId: executionContextId });
    return executionContextId;
  } catch {
    return null;
  }
}

/** The world for the current document, then the call in it. */
async function evaluateInWorld(client: CDP.Client, expression: string) {
  const contextId = await getIsolatedContextId(client);
  const options = { expression: inTopFrame(expression), returnByValue: true };
  return client.Runtime.evaluate(contextId != null ? { ...options, contextId } : options);
}

const isTimeout = (err: unknown): boolean =>
  err instanceof Error && err.message.startsWith('Timeout after');

/**
 * Shares the DOM, but its JS context is invisible to page scripts, so polling a
 * captcha-scored page leaves no main-world trace. Falls back to the main world.
 */
export async function evaluateIsolated<T>(
  client: CDP.Client,
  expression: string,
): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    // One bound over the lookup and the call: a wedged renderer answers neither.
    const reply = await withTimeout(
      evaluateInWorld(client, expression),
      EVALUATE_TIMEOUT_MS,
      'evaluateIsolated',
    ).catch((err: unknown) => {
      isolatedWorlds.delete(client);
      // A navigation took the world, or the page went quiet: one more try. A gone tab throws.
      if (attempt === 1 && !isTimeout(err)) throw err;
      return null;
    });
    if (!reply) continue;
    const thrown = reply.exceptionDetails?.exception?.description ?? reply.exceptionDetails?.text;
    if (thrown === undefined) return (reply.result?.value as T | undefined) ?? null;
    isolatedWorlds.delete(client);
    if (!thrown.includes(NOT_TOP_FRAME)) {
      log(`[browser] isolated evaluate threw: ${thrown.split('\n')[0]}`, 'warn');
      return null;
    }
  }
  return null;
}

// ── Bot wall verdict ──────────────────────────────────────────────────────────

// ── Tabs ─────────────────────────────────────────────────────────────────────

/**
 * Background by default, so it never steals focus. `background=false` only for
 * real CDP input: a hidden tab's widget drops `Input.dispatchMouseEvent`.
 */
/** Exported for the focus test: a foreground tab raises the user's window. */
export async function newBackgroundTab(
  host: string,
  port: number,
  background = true,
): Promise<{ id: string }> {
  // Target.createTarget may not register its WebSocket route at once, so probe
  // until connectable; CDP.New is the synchronous fallback, always foreground.
  let targetId: string | null = null;
  try {
    // Retried, because taking the fallback for one failed connect raises the
    // user's window.
    targetId = await pRetry(
      async () => {
        const browser = await withTimeout(
          connectCdp({ host, port }),
          10_000,
          'CDP browser-level connect',
        );
        try {
          const result = await withTimeout(
            (
              browser as unknown as {
                Target: {
                  createTarget: (o: {
                    url: string;
                    background: boolean;
                  }) => Promise<{ targetId: string }>;
                };
              }
            ).Target.createTarget({ url: 'about:blank', background }),
            10_000,
            'Target.createTarget',
          );
          return result.targetId;
        } finally {
          await browser.close().catch(() => {});
        }
      },
      { retries: 3, minTimeout: 200 },
    );
  } catch (err) {
    log(
      `[browser] Target.createTarget failed: ${err instanceof Error ? err.message : String(err)} — falling back to CDP.New, which opens in the foreground`,
      'warn',
    );
  }

  if (targetId) {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      try {
        const probe = await withTimeout(
          connectCdp({ host, port, target: targetId }),
          1_000,
          'tab probe',
        );
        await probe.close().catch(() => {});
        return { id: targetId };
      } catch {
        await sleep(100);
      }
    }
    log(
      `[browser] background target ${targetId} not connectable within 3 s — falling back to CDP.New`,
      'debug',
    );
  }

  // Fallback: CDP.New (HTTP /json/new) registers the WebSocket route synchronously.
  const fallback = await withTimeout(
    CDP.New({ host, port, url: 'about:blank' }),
    10_000,
    'CDP.New fallback',
  );
  if (!fallback?.id) throw new Error('CDP.New returned no target id');
  return { id: fallback.id };
}

export interface Tab {
  id: string;
  client: CDP.Client;
}

export interface OpenTabOptions {
  background?: boolean;
  /** Names the caller in the retry log. */
  label: string;
  /** Bounds each of the two steps; unset leaves them to newBackgroundTab's own budgets. */
  stepTimeoutMs?: number;
  retries?: number;
  minTimeout?: number;
}

const bounded = <T>(promise: Promise<T>, ms: number | undefined, label: string): Promise<T> =>
  ms === undefined ? promise : withTimeout(promise, ms, label);

/** A tab and its connection, retried as one: a target that failed to connect is not reused. */
export function openTab(host: string, port: number, options: OpenTabOptions): Promise<Tab> {
  const { background = true, label, stepTimeoutMs, retries = 2, minTimeout } = options;
  return pRetry(
    async () => {
      const target = await bounded(
        newBackgroundTab(host, port, background),
        stepTimeoutMs,
        'CDP.New',
      );
      const client = await bounded(
        connectCdp({ host, port, target: target.id }),
        stepTimeoutMs,
        'CDP connect',
      );
      return { id: target.id, client: client as CDP.Client };
    },
    {
      retries,
      ...(minTimeout === undefined ? {} : { minTimeout }),
      onFailedAttempt: ({ error, attemptNumber }) => {
        log(
          `[browser] ${label} tab connect attempt ${attemptNumber} failed: ${error.message} — retrying`,
          'debug',
        );
      },
    },
  );
}

/**
 * Each guest scrape looks like a fresh session, or LinkedIn fingerprints it and
 * starts walling. Scoped to the site's domain, so other logins survive.
 */
export async function clearSessionForUrl(client: CDP.Client, url: string): Promise<void> {
  const host = new URL(url).hostname;
  const labels = host.split('.');
  const base = labels.length > 2 ? labels.slice(-2).join('.') : host;
  const api = client as unknown as {
    Network: {
      getAllCookies: () => Promise<{
        cookies: Array<{ name: string; domain: string; path: string }>;
      }>;
      deleteCookies: (o: { name: string; domain?: string; path?: string }) => Promise<unknown>;
    };
    Storage: {
      clearDataForOrigin: (o: { origin: string; storageTypes: string }) => Promise<unknown>;
    };
  };
  try {
    const { cookies } = await api.Network.getAllCookies();
    await Promise.all(
      cookies
        .filter((ck) => ck.domain.replace(/^\./, '').endsWith(base))
        .map((ck) =>
          api.Network.deleteCookies({ name: ck.name, domain: ck.domain, path: ck.path }).catch(
            () => {},
          ),
        ),
    );
    await api.Storage.clearDataForOrigin({
      origin: new URL(url).origin,
      storageTypes: 'all',
    }).catch(() => {});
  } catch (err) {
    log(
      `[browser] clearSessionForUrl(${host}) failed: ${err instanceof Error ? err.message : err}`,
      'debug',
    );
  }
}

/**
 * Leaves exactly one blank tab, so the browser never runs out and exits. Returns
 * its id, which a caller can adopt as the work tab rather than opening another.
 */
/** Above newBackgroundTab's own worst case (4 connect+create attempts, probe,
 *  fallback). Under it, a healthy-but-slow open trips the race, and withTimeout
 *  does not cancel — so the tab lands anyway and the reset only ever adds. */
const BLANK_TAB_BUDGET_MS = 120_000;

export async function resetTabsAt(host: string, port: number): Promise<string | undefined> {
  const targets = await listTargets(host, port);
  const pages = targets.filter((t) => t.type === 'page');

  let blank: { id: string } | undefined;
  try {
    // First, so the browser is never momentarily tabless and closing.
    blank = await withTimeout(newBackgroundTab(host, port), BLANK_TAB_BUDGET_MS, 'open blank tab');
  } finally {
    // In `finally`: a reset that opens a tab and closes none is how they pile up.
    // With no blank, the oldest page stays back — closing it would exit the browser.
    const closable = blank ? pages : pages.slice(1);
    await Promise.allSettled(
      closable.map((t) =>
        withTimeout(CDP.Close({ host, port, id: t.id as string }), 5_000, 'close tab'),
      ),
    );
  }
  return blank.id;
}

// withTimeout moved to @postingwatch/core/utils: anti-bot/ needs the same guard and
// cannot import from here without a cycle.

/** Closes one tab of a browser other pages may share, opening a blank first when it is the last. */
export async function closeTabKeepingBrowser(
  host: string,
  port: number,
  id: string,
): Promise<void> {
  const pages = (await listTargets(host, port)).filter((t) => t.type === 'page');
  if (pages.every((t) => t.id === id)) {
    await withTimeout(newBackgroundTab(host, port), BLANK_TAB_BUDGET_MS, 'open blank tab');
  }
  await withTimeout(CDP.Close({ host, port, id }), 5_000, 'close tab');
}
