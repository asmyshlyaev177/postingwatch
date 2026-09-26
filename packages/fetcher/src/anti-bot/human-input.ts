/**
 * Human-like cursor and scroll input, dispatched as CDP Input events. Paths
 * come from ghost-cursor (bezier curves under Fitts's law), whose
 * ballistic-then-corrective motion beats a uniform bezier.
 */

import type CDP from 'chrome-remote-interface';
import { withTimeout } from '@jobbot/core/utils';
import { EVALUATE_TIMEOUT_MS } from './bot-bypass.js';
import { path as ghostPath } from 'ghost-cursor';
import { evaluateIsolated } from './bot-bypass.js';

export interface Point {
  x: number;
  y: number;
}

interface MoveOptions {
  /** Total movement duration in ms (excluding jitter). */
  durationMs?: number;
}

interface ScrollOptions {
  /** Total deltaY in px (positive = down). */
  deltaY: number;
  /** Optional selector to scroll over — cursor is moved there first. */
  selector?: string;
  /** Approximate duration of the scroll burst in ms. */
  durationMs?: number;
  /** Wheel ticks per second (humans top out around 20–40). */
  ticksPerSec?: number;
}

// ── Cursor state ─────────────────────────────────────────────────────────────

// CDP has no "get cursor position" — Chrome doesn't expose it. We track the
// last position we dispatched so subsequent moves curve from there.
const lastPos = new WeakMap<object, Point>();

function getLastPos(client: CDP.Client): Point {
  return lastPos.get(client) ?? { x: 100, y: 100 };
}

function setLastPos(client: CDP.Client, p: Point): void {
  lastPos.set(client, p);
}

// ── Public API ───────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function randUniform(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

const DEFAULT_DURATION_MS = 350;

/** Move the cursor along a humanized curve from its last known position to (x, y). */
async function humanMove(client: CDP.Client, to: Point, options: MoveOptions = {}): Promise<void> {
  const from = getLastPos(client);
  const duration = options.durationMs ?? DEFAULT_DURATION_MS;

  // ghost-cursor path uses bezier curves with Fitts's law for step count
  const points = ghostPath(from, to) as Point[];

  // Per-step delay with jitter — humans don't move at uniform sampling rates.
  const baseStep = duration / points.length;
  for (const p of points) {
    await client.Input.dispatchMouseEvent({
      type: 'mouseMoved',
      x: p.x,
      y: p.y,
      button: 'none',
    });
    await sleep(Math.max(1, baseStep * randUniform(0.6, 1.4)));
  }
  setLastPos(client, to);
}

/** Click at (x, y) after a humanized approach. */
export async function humanClick(
  client: CDP.Client,
  to: Point,
  options: MoveOptions = {},
): Promise<void> {
  await humanMove(client, to, options);
  // Brief settle before pressing — humans don't click mid-flight.
  await sleep(randUniform(40, 110));
  await client.Input.dispatchMouseEvent({
    type: 'mousePressed',
    x: to.x,
    y: to.y,
    button: 'left',
    clickCount: 1,
  });
  await sleep(randUniform(40, 120));
  await client.Input.dispatchMouseEvent({
    type: 'mouseReleased',
    x: to.x,
    y: to.y,
    button: 'left',
    clickCount: 1,
  });
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

async function getRect(client: CDP.Client, selector: string): Promise<Rect | null> {
  const expr = `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  })()`;
  return (await evaluateIsolated<Rect>(client, expr)) ?? null;
}

async function getViewport(client: CDP.Client): Promise<{ w: number; h: number }> {
  const v = await evaluateIsolated<{ w: number; h: number }>(
    client,
    '({ w: window.innerWidth, h: window.innerHeight })',
  );
  return v ?? { w: 1280, h: 800 };
}

/** False when the element was not found or had zero size. */
export async function humanClickSelector(
  client: CDP.Client,
  selector: string,
  index = 0,
): Promise<boolean> {
  const expr = `(() => {
    const els = document.querySelectorAll(${JSON.stringify(selector)});
    const el = els[${index}];
    if (!el) return null;
    const vp = { w: window.innerWidth, h: window.innerHeight };
    let r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > vp.h || r.right < 0 || r.left > vp.w) {
      el.scrollIntoView({ block: 'center', inline: 'center' });
      r = el.getBoundingClientRect();
    }
    return { x: r.x, y: r.y, w: r.width, h: r.height, vw: vp.w, vh: vp.h };
  })()`;
  const r = await evaluateIsolated<Rect & { vw: number; vh: number }>(client, expr);
  if (!r || r.w <= 0 || r.h <= 0) return false;

  // Aim for a point inside the element, biased toward center but not on it —
  // real users rarely land on the geometric center pixel.
  const px = Math.max(2, Math.min(r.w - 2, r.w * randUniform(0.3, 0.7)));
  const py = Math.max(2, Math.min(r.h - 2, r.h * randUniform(0.3, 0.7)));
  const target: Point = {
    x: Math.max(0, Math.min(r.vw - 1, r.x + px)),
    y: Math.max(0, Math.min(r.vh - 1, r.y + py)),
  };
  await humanClick(client, target);
  return true;
}

/** False when the element was unclickable and took a synthetic value instead. */
export async function humanType(
  client: CDP.Client,
  selector: string,
  text: string,
): Promise<boolean> {
  const focused = await humanClickSelector(client, selector);
  if (!focused) {
    await withTimeout(
      client.Runtime.evaluate({
        expression: `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        el.focus();
        el.value = ${JSON.stringify(text)};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`,
      }),
      EVALUATE_TIMEOUT_MS,
      'humanType fallback',
    );
    return false;
  }
  await sleep(randUniform(80, 180));
  for (const ch of text) {
    // type:'char' carries the char's text with no virtual key code, so no
    // keymap handling; the inter-character delay supplies the keyDown timing.
    await client.Input.dispatchKeyEvent({ type: 'char', text: ch });
    // Common-language English digraphs average ~150 ms; rare chars slower.
    await sleep(randUniform(60, 200));
  }
  // Some forms only react to change on blur — explicit dispatch covers them.
  await withTimeout(
    client.Runtime.evaluate({
      expression: `document.querySelector(${JSON.stringify(selector)})?.dispatchEvent(new Event('change', { bubbles: true }))`,
    }),
    EVALUATE_TIMEOUT_MS,
    'humanType change',
  );
  return true;
}

/** A few wheel ticks with rising-then-falling magnitudes, jittered. */
export async function humanScroll(client: CDP.Client, options: ScrollOptions): Promise<void> {
  const duration = options.durationMs ?? 600;
  const ticksPerSec = options.ticksPerSec ?? 18;
  const ticks = Math.max(3, Math.round((duration / 1000) * ticksPerSec));

  // Position cursor over the scroll target so wheel events land on it.
  let anchor: Point;
  if (options.selector) {
    const rect = await getRect(client, options.selector);
    if (rect && rect.w > 0 && rect.h > 0) {
      anchor = {
        x: rect.x + rect.w * randUniform(0.3, 0.7),
        y: rect.y + rect.h * randUniform(0.3, 0.7),
      };
    } else {
      const vp = await getViewport(client);
      anchor = { x: vp.w / 2, y: vp.h / 2 };
    }
  } else {
    const vp = await getViewport(client);
    anchor = { x: vp.w * randUniform(0.4, 0.6), y: vp.h * randUniform(0.4, 0.6) };
  }
  await humanMove(client, anchor, { durationMs: 250 });

  // Tick magnitudes: weight middle ticks heavier (rising-then-falling).
  const weights: number[] = [];
  for (let i = 0; i < ticks; i++) {
    const t = i / Math.max(1, ticks - 1);
    weights.push(Math.sin(Math.PI * t) + 0.4); // 0.4 baseline so edges still move
  }
  const wsum = weights.reduce((a, b) => a + b, 0);

  for (let i = 0; i < ticks; i++) {
    const jitter = randUniform(0.85, 1.15);
    const dy = (options.deltaY * weights[i]) / wsum;
    const microJitterX = (Math.random() * 2 - 1) * 0.6; // humans accidentally nudge X
    await client.Input.dispatchMouseEvent({
      type: 'mouseWheel',
      x: anchor.x,
      y: anchor.y,
      deltaX: microJitterX,
      deltaY: dy * jitter,
    });
    await sleep(Math.max(8, (1000 / ticksPerSec) * randUniform(0.7, 1.3)));
  }
}
