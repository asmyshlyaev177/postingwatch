/**
 * The fetcher's browsers are muted, and a browser holding a captcha is unmuted until the
 * challenge ends, so the user hears an audio captcha and nothing else.
 */

import { describe, it, expect } from 'vitest';
import { openPage, runFetch, useSuite } from './harness.js';
import { VERIFY_POSTINGS, resetBotWalls, visitsTo } from './scenarios/bot-walls.js';

const suite = useSuite(resetBotWalls);

const on = (pathname: string) => `${suite.server.url}${pathname}`;

// Fixed by the "key" in packages/fetcher/audio-extension/manifest.json.
const CONTROL_URL = 'chrome-extension://fgonjlbmibndbddeiameejijecofpgcm/control.html';

interface TabSound {
  url: string;
  muted: boolean;
}

/** Every tab's mute state, read through the extension's own page. */
async function readTabSound(): Promise<TabSound[]> {
  const page = await openPage(suite.browser.profileDir, CONTROL_URL);
  try {
    // openPage's evaluate does not await a promise, so the answer is parked on window.
    await page.evaluate(
      `chrome.tabs.query({}).then((ts) => { window.sound = ts.map((t) => ({ url: t.url, muted: t.mutedInfo.muted })); })`,
    );
    for (let i = 0; i < 20; i++) {
      const sound = await page.evaluate<TabSound[] | undefined>('window.sound');
      if (sound) return sound.filter((t) => t.url !== CONTROL_URL);
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('the audio extension did not answer');
  } finally {
    await page.close();
  }
}

// 3 s held until dashboard-tabs opened four tabs at once beside it (2026-10-27). The reading
// returns once every tab is muted, so a passing run never waits this long.
const SETTLE_MS = 10_000;

/** The tabs' sound once no tab is unmuted, or the last reading after SETTLE_MS. */
async function readTabSoundOnceSettled(): Promise<TabSound[]> {
  const until = Date.now() + SETTLE_MS;
  for (;;) {
    const tabs = await readTabSound();
    if (tabs.every((t) => t.muted) || Date.now() >= until) return tabs;
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** Samples every tab's sound until `done` settles. */
async function sampleWhile(done: Promise<unknown>): Promise<TabSound[]> {
  const samples: TabSound[] = [];
  let isDone = false;
  void done.finally(() => (isDone = true));
  while (!isDone) {
    // A run closes every tab at its start and end, the sampling one included.
    samples.push(...(await readTabSound().catch(() => [])));
    await new Promise((r) => setTimeout(r, 300));
  }
  return samples;
}

describe('the browser sound', () => {
  it('is muted on a normal page', async () => {
    const page = await openPage(suite.browser.profileDir, on('/bot-walls/verify/jobs'));
    try {
      const tabs = await readTabSound();
      expect(tabs.map((t) => t.url)).toContain(on('/bot-walls/verify/jobs'));
      expect(tabs.filter((t) => !t.muted)).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('is on while a challenge is up, and off again once it ends', async () => {
    const run = runFetch(suite.api, [on('/bot-walls/verify/jobs')]);
    const samples = await sampleWhile(run);
    const { jobs, messages } = await run;
    // A control call that fails or times out is logged once, at debug level; the sound lines show which.
    const soundLines = messages.filter((m) => m.startsWith('[audio]'));

    expect(visitsTo('/bot-walls/verify'), 'both postings met the wall').toBe(2);
    expect(visitsTo('/bot-walls/verify/pass'), 'one wall lifted').toBe(1);
    expect(jobs.find((j) => j.title === VERIFY_POSTINGS.lifts.title)).toBeDefined();

    const onChallenge = samples.filter((t) => t.url.includes('/bot-walls/verify?'));
    expect(onChallenge.length, 'a sample caught the challenge page').toBeGreaterThan(0);
    expect(
      onChallenge.some((t) => !t.muted),
      `unmuted while the challenge was up\n${soundLines.join('\n')}`,
    ).toBe(true);

    // The run's closing tab reset opens a blank tab the extension's worker mutes on its own
    // event, after waking; under the full suite's load that lands up to seconds later (2026-10-23).
    const after = await readTabSoundOnceSettled();
    expect(after.length).toBeGreaterThan(0);
    expect(
      after.filter((t) => !t.muted),
      `muted again once both challenges ended\n${soundLines.join('\n')}`,
    ).toEqual([]);
    expect(soundLines.at(-1)).toMatch(/^\[audio\] muted/);
  });
});
