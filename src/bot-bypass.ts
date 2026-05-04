import CDP from 'chrome-remote-interface';
import { analyzeBotChallenge } from './ollama.js';
import type { PageContent } from './browser.js';

// ── Bot phrase detection ──────────────────────────────────────────────────────

export const BOT_PHRASES = [
  'checking your browser',
  'just a moment',
  'ddos protection',
  'verify you are human',
  "prove you're human",
  'are you a robot',
  'enable javascript and cookies',
  'too many requests',
  'security verification',
  'malicious bots',
  'ray id',
  'performance and security by cloudflare',
];

export function looksLikeBotPage(text: string): boolean {
  const lc = text.toLowerCase();
  return BOT_PHRASES.filter((p) => lc.includes(p)).length >= 1;
}

// ── Bypass ────────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Moves the cursor from (fromX, fromY) to (toX, toY) in small steps with
 * slight random noise, mimicking a human hand moving to a target.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function humanMove(em: any, fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
  const steps = 18 + Math.floor(Math.random() * 10); // 18–27 steps
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const noise = i < steps ? (Math.random() - 0.5) * 6 : 0;
    const x = Math.round(fromX + (toX - fromX) * t + noise);
    const y = Math.round(fromY + (toY - fromY) * t + noise);
    await em.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
    await sleep(8 + Math.floor(Math.random() * 22)); // 8–30 ms per step
  }
}

function withCdpTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms: ${label}`)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

/**
 * Attempts to bypass a bot challenge, up to `maxAttempts` times:
 *   1. Registers a safe race-based listener for the next page navigation before
 *      doing anything so Cloudflare's auto-redirect is captured even if it fires
 *      during the LLM call.
 *   2. Takes a screenshot and asks the vision LLM where to click (Turnstile /
 *      checkbox challenges). Best-effort — skipped on connection errors.
 *   3. Dispatches the click if the LLM identified one. On retry, reuses the
 *      previous click coordinates without another LLM call.
 *   4. Waits up to 45 s for Cloudflare to auto-navigate to the real page.
 *   5. Re-extracts page content. If still bot, repeats (up to maxAttempts).
 */
export async function tryBotBypass(
  client: CDP.Client,
  url: string,
  waitMs: number,
  pageExtractorFn: (selector: string) => PageContent,
  selector = 'body',
  maxAttempts = 2,
): Promise<PageContent | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const em = client as any;
  const { Runtime } = client;

  let prevClickX: number | null = null;
  let prevClickY: number | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    console.log(`[bot-bypass] Attempt ${attempt}/${maxAttempts} for ${url}`);
    try {
      // ── Safe navigation race (no withTimeout — avoids unhandled rejection) ──
      // We build a Promise.race where NEITHER branch can ever reject, so there
      // is no risk of an unhandled rejection crashing the process.
      let autoNavigated = false;
      const navRace = Promise.race([
        (em.Page.loadEventFired() as Promise<unknown>)
          .then(() => { autoNavigated = true; })
          .catch(() => {}),        // swallow CDP errors
        sleep(45_000),             // silent timeout — never rejects
      ]);

      // ── Vision LLM (only on first attempt, or if no prev coordinates) ───────
      let clickX: number | null = prevClickX;
      let clickY: number | null = prevClickY;

      if (clickX == null) {
        try {
          const screenshot = (await withCdpTimeout(
            em.Page.captureScreenshot({ format: 'jpeg', quality: 75 }),
            8_000,
            'captureScreenshot',
          )) as { data: string };

          let vw = 1280;
          let vh = 800;
          let dpr = 1;
          try {
            const metrics = (await em.Page.getLayoutMetrics()) as {
              layoutViewport?: { clientWidth: number; clientHeight: number };
            };
            vw = metrics.layoutViewport?.clientWidth ?? 1280;
            vh = metrics.layoutViewport?.clientHeight ?? 800;
          } catch { /* use defaults */ }
          try {
            const dprRes = (await Runtime.evaluate({ expression: 'window.devicePixelRatio', returnByValue: true }));
            dpr = (dprRes?.result?.value as number) || 1;
          } catch { /* default 1 */ }

          // Screenshot is captured at device pixel resolution; tell LLM the actual
          // image dimensions so coordinates it returns are in screenshot pixel space.
          const action = await analyzeBotChallenge(
            screenshot.data,
            Math.round(vw * dpr),
            Math.round(vh * dpr),
          );
          if (action) {
            if (action.action === 'click' && action.x != null && action.y != null) {
              // Convert screenshot pixels → CSS pixels for Input.dispatchMouseEvent
              const cssX = Math.round(action.x / dpr);
              const cssY = Math.round(action.y / dpr);
              console.log(`[bot-bypass] LLM: click at screenshot (${action.x}, ${action.y}) → CSS (${cssX}, ${cssY}) dpr=${dpr} — ${action.description}`);
              clickX = cssX;
              clickY = cssY;
              prevClickX = clickX;
              prevClickY = clickY;
            } else {
              console.log(`[bot-bypass] LLM: action="${action.action}" — ${action.description}`);
            }
          } else {
            console.error('[bot-bypass] Vision LLM returned no response');
          }
        } catch (err) {
          console.error('[bot-bypass] Screenshot/LLM error —', err instanceof Error ? err.message : err);
        }
      } else {
        console.log(`[bot-bypass] Reusing previous click (${clickX}, ${clickY}) without LLM`);
      }

      // ── Click (best-effort, human-like movement) ────────────────────────────
      if (clickX != null && clickY != null) {
        try {
          // Approach from slightly above-left so the path is short and avoids
          // hovering over unrelated challenge-page elements.
          const startX = Math.max(0, clickX - 60 - Math.floor(Math.random() * 40));
          const startY = Math.max(0, clickY - 40 - Math.floor(Math.random() * 30));
          await humanMove(em, startX, startY, clickX, clickY);
          await sleep(80 + Math.floor(Math.random() * 120));
          await em.Input.dispatchMouseEvent({ type: 'mousePressed', x: clickX, y: clickY, button: 'left', buttons: 1, clickCount: 1 });
          await sleep(60 + Math.floor(Math.random() * 80));
          await em.Input.dispatchMouseEvent({ type: 'mouseReleased', x: clickX, y: clickY, button: 'left', clickCount: 1 });
          console.log(`[bot-bypass] Clicked (${clickX}, ${clickY})`);
        } catch (clickErr) {
          console.warn('[bot-bypass] Click failed —', clickErr instanceof Error ? clickErr.message : clickErr);
        }
      }

      // ── Wait for Cloudflare auto-navigate (safe — never throws) ─────────────
      console.log('[bot-bypass] Waiting up to 45 s for page auto-navigate...');
      await navRace;
      if (!autoNavigated) {
        console.warn('[bot-bypass] No auto-navigate within 45 s — extracting current state');
      }

      // Wait for network to settle after navigation
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(waitMs * 2, 4_000));
        (em as EventTarget & { on: (e: string, cb: () => void) => void })
          .on?.('Network.loadingFinished', () => { clearTimeout(timer); resolve(); });
      });

      // ── Extract and check ────────────────────────────────────────────────────
      const evalResult = await withCdpTimeout(
        Runtime.evaluate({
          expression: `(${pageExtractorFn.toString()})(${JSON.stringify(selector)})`,
          returnByValue: true,
        }),
        5_000,
        'bypass extract',
      );
      const value = evalResult?.result?.value as PageContent | undefined;
      const textLen = value?.text.length ?? 0;
      if (value && !looksLikeBotPage(value.text)) {
        console.log(`[bot-bypass] Attempt ${attempt} succeeded — ${textLen} chars extracted`);
        return value;
      }
      console.warn(`[bot-bypass] Attempt ${attempt} failed — page still looks like a bot challenge (${textLen} chars)`);
    } catch (err) {
      console.error(`[bot-bypass] Attempt ${attempt} error:`, err instanceof Error ? err.message : String(err));
    }
  }

  console.error('[bot-bypass] All attempts failed — site may be blocking at origin level');
  return null;
}
