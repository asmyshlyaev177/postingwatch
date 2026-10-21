/**
 * Bot-challenge dispatcher on `BOT_BYPASS_MODE`: `off` leaves it alone, `auto` lets SeleniumBase
 * click the widget before falling back, `manual` fronts the tab and waits for a human. A block
 * is never waited on: it has no widget, and no human can lift it.
 */

import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type CDP from 'chrome-remote-interface';
import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { notifyDesktop } from '@postingwatch/core/notifier';
import { detectBotWall, readBotWall, readPageSignals } from './bot-bypass.js';
import { solveCaptcha } from '../sidecar.js';
import { getBrowserViewUrl, isContainerMode, raiseContainerWindow } from '../browser-container.js';
import { withSoundOn } from './sound.js';

const run = promisify(execFile);

// A widget click is confirmed in seconds; anything slower is a challenge the
// click did not satisfy, and the manual fallback is what handles those.
export const AUTO_CLEAR_TIMEOUT_MS = 15_000;

/** Which browser and tab the challenge is in, so the solver can find it. */
export interface ChallengeTab {
  profile: 'main' | 'search';
  targetId: string;
}

/** Two paths because Wayland forbids a client raising its own window — ../CLAUDE.md. */
export async function raiseBrowserWindow(
  port: number | undefined,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  // The container's X screen is one no host tool can see.
  if (isContainerMode()) return port ? raiseContainerWindow(port) : undefined;
  // wmctrl and hyprctl are Linux tools: on Windows and macOS the CDP front above is all there is.
  if (platform !== 'linux') return;
  if (!process.env.HYPRLAND_INSTANCE_SIGNATURE) {
    try {
      spawn('wmctrl', ['-a', 'Chrome'], { stdio: 'ignore' }).on('error', () => {});
    } catch {
      // wmctrl not installed — skip silently
    }
    return;
  }
  if (!port) return;
  try {
    // Lowest pid is the browser's main process, the one owning the window.
    const { stdout } = await run('pgrep', ['-f', '--', `--remote-debugging-port=${port}`]);
    const pid = stdout.split('\n')[0]?.trim();
    if (!pid) return;
    await run('hyprctl', ['dispatch', `hl.dsp.focus({ window = "pid:${pid}" })`]);
  } catch (err) {
    log(`[bot-bypass] window raise failed: ${err instanceof Error ? err.message : err}`, 'warn');
  }
}

/** Fronts the tab via CDP, then the window at the OS level. */
async function focusBrowserTab(client: CDP.Client): Promise<void> {
  if (!config.botBypass.focusTab) return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = client as any;
    if (c.Target?.activateTarget && c.target?.targetId) {
      await c.Target.activateTarget({ targetId: c.target.targetId });
    } else if (c.Page?.bringToFront) {
      await c.Page.bringToFront();
    }
  } catch (err) {
    log(`[bot-bypass] tab focus failed: ${err instanceof Error ? err.message : err}`, 'warn');
  }
  await raiseBrowserWindow((client as unknown as { port?: number }).port);
}

/** Manual mode only: this takes the foreground from whatever the user is doing. */
export async function revealChallengeTab(client: CDP.Client): Promise<void> {
  if (config.botBypass.mode !== 'manual') return;
  await focusBrowserTab(client);
}

/**
 * Shared by the manual flow and by handlers hitting challenges mid-sweep,
 * outside handleBotChallenge — the Google sweep re-hits /sorry on later boards.
 */
export async function alertUserToChallenge(
  client: CDP.Client,
  message: string,
  timeoutMs = config.botBypass.manualTimeoutMs,
): Promise<void> {
  await focusBrowserTab(client);
  if (!process.env.SKIP_DESKTOP_NOTIFICATIONS) {
    notifyDesktop('PostingWatch — captcha challenge', message, timeoutMs);
  }
}

/** Polls until the challenge is gone, then lets the page settle. Turning into a block ends it. */
async function pollUntilCleared(client: CDP.Client, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
    const wall = await readBotWall(client);
    if (wall?.kind === 'block') return false;
    if (wall) continue;
    await waitForRealContent(client);
    return true;
  }
  return false;
}

/**
 * Auto mode only. True means SeleniumBase clicked a widget, NOT that the page
 * cleared — reCAPTCHA answers a click with an image grid. Verify, then decide.
 */
export async function solveChallengeWidget(tab: ChallengeTab): Promise<boolean> {
  if (config.botBypass.mode !== 'auto') return false;
  return solveCaptcha(tab.profile, tab.targetId).catch((err) => {
    log(`[bot-bypass] auto solve failed: ${err instanceof Error ? err.message : err}`, 'warn');
    return false;
  });
}

/** Clicks the widget through SeleniumBase; the page still has to clear itself. */
async function autoResolve(client: CDP.Client, tab: ChallengeTab): Promise<boolean> {
  if (!(await solveChallengeWidget(tab))) return false;
  log('[bot-bypass] solver clicked the widget — waiting for the page to clear');
  return pollUntilCleared(client, AUTO_CLEAR_TIMEOUT_MS);
}

/** Focus, notify, then poll until it clears or BOT_MANUAL_TIMEOUT_MS runs out. */
async function manualResolve(client: CDP.Client): Promise<boolean> {
  const timeoutMs = config.botBypass.manualTimeoutMs;
  log(`[bot-bypass] manual mode: focusing tab, waiting up to ${timeoutMs}ms for human`);
  // The container's browsers have no window on this desktop, only the neko tab.
  const where = isContainerMode()
    ? `in the browser tab at ${getBrowserViewUrl()}`
    : 'in the browser';
  await alertUserToChallenge(
    client,
    `Solve the bot challenge ${where} within ${Math.round(timeoutMs / 1000)}s`,
    timeoutMs,
  );

  if (await pollUntilCleared(client, timeoutMs)) {
    log('[bot-bypass] challenge cleared by user');
    return true;
  }
  log('[bot-bypass] manual timeout — challenge still present, proceeding anyway', 'warn');
  return false;
}

/**
 * Without this the next pageExtractor captures the transitional DOM and the
 * caller sees zero job links. Indeed re-flashes the captcha for a second pass,
 * so body text alone is not proof the challenge is gone.
 */
async function waitForRealContent(
  client: CDP.Client,
  hardTimeoutMs = config.botBypass.settleTimeoutMs,
): Promise<void> {
  const deadline = Date.now() + hardTimeoutMs;
  let lastUrl = '';
  let lastLen = 0;
  let stableTicks = 0;
  let sawChallengeAgain = false;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    const page = await readPageSignals(client);
    if (!page.url) continue;

    // Indeed re-flashes the captcha after the first solve.
    if (detectBotWall(page)) {
      sawChallengeAgain = true;
      stableTicks = 0;
      lastUrl = page.url;
      lastLen = page.text.length;
      continue;
    }

    // Three consecutive ticks, or a transitional state between two challenge
    // passes (blank reload, partial render) would pass as settled.
    if (page.url === lastUrl && Math.abs(page.text.length - lastLen) < 200) {
      stableTicks++;
      if (stableTicks >= 3) {
        const note = sawChallengeAgain ? ' (after a second captcha pass)' : '';
        log(
          `[bot-bypass] post-challenge page settled${note} (${page.text.length} chars at ${page.url})`,
        );
        return;
      }
    } else {
      stableTicks = 0;
    }
    lastUrl = page.url;
    lastLen = page.text.length;
  }
  log(`[bot-bypass] post-challenge settle timed out at ${hardTimeoutMs}ms — proceeding`, 'warn');
}

/**
 * Called by the scraper after every navigation. True when no challenge is
 * present or it was resolved; the caller extracts page content either way.
 */
export async function handleBotChallenge(client: CDP.Client, tab?: ChallengeTab): Promise<boolean> {
  if (config.botBypass.mode === 'off') return true;

  const wall = await readBotWall(client);
  if (!wall) return true;
  if (wall.kind === 'block') {
    log(`[bot-bypass] blocked (${wall.evidence}) — nothing to solve, not waiting`, 'warn');
    return false;
  }
  log(`[bot-bypass] challenge detected (${wall.evidence})`);
  return withSoundOn(client, () => resolveChallenge(client, tab));
}

async function resolveChallenge(client: CDP.Client, tab?: ChallengeTab): Promise<boolean> {
  // Clicking a site's captcha is a decision, so off and manual never do it.
  // The solve itself never fronts; only the fallback below interrupts.
  if (config.botBypass.mode === 'auto' && tab) {
    if (await autoResolve(client, tab)) {
      log('[bot-bypass] challenge cleared by the solver');
      return true;
    }
    log('[bot-bypass] solver did not clear it — falling back to a manual solve');
  }

  return manualResolve(client);
}
