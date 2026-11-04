/**
 * A browser is muted except while a captcha waits on the user. CDP has no tab mute and
 * --mute-audio cannot be lifted, so audio-extension/ holds the state and this drives it.
 */

import path from 'node:path';
import CDP from 'chrome-remote-interface';
import { log } from '@postingwatch/core/debug';
import { repoRoot } from '@postingwatch/core/paths';
import { withTimeout } from '@postingwatch/core/utils';
import { sleep } from '../pool.js';
import { connectCdp } from '../tab.js';

// From the repo, not beside this module: the bundle in dist/ runs this code too.
export const AUDIO_EXTENSION_DIR = path.join(repoRoot, 'packages', 'fetcher', 'audio-extension');

// Fixed by the manifest's "key".
const CONTROL_URL = 'chrome-extension://fgonjlbmibndbddeiameejijecofpgcm/control.html';
const CONTROL_TIMEOUT_MS = 5_000;
const READY_POLL_MS = 50;

// Challenges overlap across parallel tabs; only the last one to end may mute.
const challengesOpen = new Map<string, number>();
let hasLoggedMissing = false;

interface Endpoint {
  host: string;
  port: number;
}

/** The control page rather than the worker: the worker sleeps after ~30 s idle and its target goes. */
async function evaluateOnControlPage(endpoint: Endpoint, expression: string): Promise<void> {
  const browser = await connectCdp(endpoint);
  const { targetId } = await browser.Target.createTarget({ url: CONTROL_URL, background: true });
  try {
    const page = await connectCdp({ ...endpoint, target: targetId });
    try {
      await waitForControlScript(page);
      const { exceptionDetails } = await page.Runtime.evaluate({ expression, awaitPromise: true });
      if (exceptionDetails) throw new Error(exceptionDetails.text);
    } finally {
      await page.close().catch(() => {});
    }
  } finally {
    await browser.Target.closeTarget({ targetId }).catch(() => {});
    await browser.close().catch(() => {});
  }
}

/** A browser without the extension (attach mode, Chrome stable) shows an error page instead. */
async function waitForControlScript(page: CDP.Client): Promise<void> {
  for (;;) {
    const { result } = await page.Runtime.evaluate({
      expression: `typeof setMuted === 'function' ? 'ready' : document.readyState`,
      returnByValue: true,
    });
    if (result.value === 'ready') return;
    if (result.value === 'complete') throw new Error('the audio extension is not loaded');
    await sleep(READY_POLL_MS);
  }
}

async function setBrowserMuted(endpoint: Endpoint, muted: boolean): Promise<void> {
  const where = `${endpoint.host}:${endpoint.port}`;
  try {
    const call = evaluateOnControlPage(endpoint, `setMuted(${muted})`);
    await withTimeout(call, CONTROL_TIMEOUT_MS, 'audio control');
    log(`[audio] ${muted ? 'muted' : 'unmuted'} the browser at ${where}`);
  } catch (err) {
    if (hasLoggedMissing) return;
    hasLoggedMissing = true;
    const reason = err instanceof Error ? err.message : String(err);
    log(
      `[audio] cannot set the sound of the browser at ${where} (${reason}) — leaving it`,
      'debug',
    );
  }
}

function endpointOf(client: CDP.Client): Endpoint | null {
  const { host, port } = client as unknown as Partial<Endpoint>;
  return host && port ? { host, port: Number(port) } : null;
}

/** Sound on in the client's browser for as long as `wait` runs, so the user hears an audio captcha. */
export async function withSoundOn<T>(client: CDP.Client, wait: () => Promise<T>): Promise<T> {
  const endpoint = endpointOf(client);
  if (!endpoint) return wait();
  const key = `${endpoint.host}:${endpoint.port}`;
  const open = challengesOpen.get(key) ?? 0;
  challengesOpen.set(key, open + 1);
  if (open === 0) await setBrowserMuted(endpoint, false);
  try {
    return await wait();
  } finally {
    const left = (challengesOpen.get(key) ?? 1) - 1;
    if (left > 0) challengesOpen.set(key, left);
    else challengesOpen.delete(key);
    if (left === 0) await setBrowserMuted(endpoint, true);
  }
}
