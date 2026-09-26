import type CDP from 'chrome-remote-interface';
import { withTimeout } from '@jobbot/core/utils';

// A renderer stuck in a loop answers no CDP evaluate at all. Generous, because
// every caller that needs a tighter bound already wraps this in its own.
export const EVALUATE_TIMEOUT_MS = 10_000;

// ── Isolated-world evaluation ─────────────────────────────────────────────────

const isolatedCtx = new WeakMap<CDP.Client, number>();

async function getIsolatedContextId(client: CDP.Client): Promise<number | null> {
  const cached = isolatedCtx.get(client);
  if (cached != null) return cached;
  try {
    const { frameTree } = await client.Page.getFrameTree();
    const { executionContextId } = await client.Page.createIsolatedWorld({
      frameId: frameTree.frame.id,
      worldName: 'jb_iso',
    });
    isolatedCtx.set(client, executionContextId);
    return executionContextId;
  } catch {
    return null;
  }
}

/**
 * Shares the DOM, but its JS context is invisible to page scripts, so polling a
 * captcha-scored page leaves no main-world trace. Falls back to the main world.
 */
export async function evaluateIsolated<T>(
  client: CDP.Client,
  expression: string,
): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const contextId = await getIsolatedContextId(client);
    try {
      const r = await withTimeout(
        client.Runtime.evaluate(
          contextId != null
            ? { expression, contextId, returnByValue: true }
            : { expression, returnByValue: true },
        ),
        EVALUATE_TIMEOUT_MS,
        'evaluateIsolated',
      );
      // In-page exception with a stale/torn-down context → recreate and retry.
      if (r.exceptionDetails && contextId != null) {
        isolatedCtx.delete(client);
        continue;
      }
      return (r?.result?.value as T | null) ?? null;
    } catch (err) {
      // Protocol reject (typically "Cannot find context with specified id"
      // after a navigation) → drop the cached world and retry once.
      if (contextId != null) {
        isolatedCtx.delete(client);
        continue;
      }
      throw err;
    }
  }
  return null;
}

// ── Bot phrase detection ──────────────────────────────────────────────────────

/**
 * One match is enough. pageExtractor surfaces iframes as `[iframe <host>] …`, so
 * a cross-origin captcha frame shows up here even when its body is unreachable.
 */
export const STRONG_BOT_MARKERS = [
  // DataDome (wellfound, others) — host only appears on blocked pages.
  'captcha-delivery.com',
  // Cloudflare Turnstile / managed challenge — both URL fragments are
  // specific to challenge pages.
  'challenges.cloudflare.com',
  'cdn-cgi/challenge-platform',
  // Brave Search bot challenge ("Quick check before you continue searching").
  'quick check before you continue',
  // 'recaptcha' / 'hcaptcha.com' are deliberately absent — legitimate sites embed
  // both. A real interstitial carries phrases and trips the weak tier instead.
];

/** Each can appear in ordinary prose, so two must match to flip the verdict. */
export const BOT_PHRASES = [
  'checking your browser',
  'just a moment',
  'ddos protection',
  'verify you are human',
  'verifying you are human',
  'verify you are not a bot',
  "prove you're human",
  'are you a robot',
  'enable javascript and cookies',
  'too many requests',
  'security verification',
  'malicious bots',
  'ray id',
  'performance and security by cloudflare',
  'additional verification required',
  // Google's "/sorry/" interstitial shown when it flags automated search traffic.
  'unusual traffic',
  'our systems have detected',
  "i'm not a robot",
];

/** The one bot verdict, so a page blocked in one path is blocked in all of them. */
export function isBotPage(text: string): boolean {
  if (!text) return false;
  const lc = text.toLowerCase();
  if (STRONG_BOT_MARKERS.some((p) => lc.includes(p))) return true;
  return BOT_PHRASES.filter((p) => lc.includes(p)).length >= 2;
}

/** Page text plus iframe hosts, in pageExtractor's shape, so the verdict matches. */
export async function pageTextForBotCheck(client: CDP.Client): Promise<string> {
  const v = await evaluateIsolated<string>(
    client,
    `(() => {
      const text = (document.body?.innerText ?? '').replace(/\\s+/g, ' ').trim();
      const parts = [];
      for (const f of document.querySelectorAll('iframe[src]')) {
        let host = '';
        try { host = new URL(f.src).hostname; } catch {}
        if (host) parts.push('[iframe ' + host + ']');
      }
      return parts.length ? text + '\\n' + parts.join('\\n') : text;
    })()`,
  );
  return v ?? '';
}
