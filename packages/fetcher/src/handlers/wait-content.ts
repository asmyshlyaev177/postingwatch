/**
 * Readiness gates for detail pages.
 *
 * Network-idle fires while the description container is still filling, and a
 * truncated body defeats simhash dedup. Polling until text stops growing catches it.
 */

type Evaluate = (expression: string) => Promise<unknown>;

interface StableTextOptions {
  /** Ignore readings below this — the container is still empty chrome. */
  minChars?: number;
  /** Give up and extract whatever is there. Never throws. */
  timeoutMs?: number;
  pollMs?: number;
  /** Consecutive equal readings required before declaring the page settled. */
  stableReads?: number;
}

/**
 * Selectors in order, first present wins. None present reads as 0: an SPA's <body>
 * holds its inline script text, which clears any floor before the posting renders.
 */
export function waitForStableText(
  selectors: string[],
  { minChars = 200, timeoutMs = 8000, pollMs = 200, stableReads = 2 }: StableTextOptions = {},
): (evaluate: Evaluate) => Promise<void> {
  const js = `(() => {
    for (const s of ${JSON.stringify(selectors)}) {
      const el = document.querySelector(s);
      if (el) return (el.textContent || '').length;
    }
    return 0;
  })()`;

  return async (evaluate: Evaluate) => {
    const deadline = Date.now() + timeoutMs;
    let last = -1;
    let stable = 0;
    while (Date.now() < deadline) {
      const len = await evaluate(js);
      if (typeof len === 'number' && len >= minChars) {
        if (len === last) {
          if (++stable >= stableReads) return;
        } else {
          stable = 0;
        }
        last = len;
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
  };
}

/**
 * A main-content root beats <body>, whose tickers and banners mutate forever.
 * The short timeout is deliberate — a settled page costs two polls.
 */
export const waitForDetailContentDefault = waitForStableText(
  ['main', 'article', '[role="main"]', '#content', '#main', 'body'],
  { timeoutMs: 6000 },
);
