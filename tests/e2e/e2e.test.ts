/**
 * The real pipeline against the local fixture server: the API (with its
 * classifier worker) on a free port and a scratch DATA_DIR, then `pnpm fetcher`
 * as a subprocess pointed at both. No browser, LLM or storage mocking.
 *
 * The browser is the suite's own, on a scratch profile; every LLM gate is
 * disabled so no model is needed. Run with `pnpm test:e2e`.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JOBS } from './fixture-app/src/fixtures.js';
import { holdProfile, releaseProfile, runFetch, useSuite } from './harness.js';
import type { FetchOutcome } from './harness.js';

const suite = useSuite();

/** The generic board always runs first, as the healthy site beside each scenario. */
const fetchWith = (extraSites: string[] = [], env: Record<string, string> = {}) =>
  runFetch(suite.api, [`${suite.server.url}/generic/jobs`, ...extraSites], env);

describe('happy path — generic list page', () => {
  it('the fetcher exits with code 0', async () => {
    const { exitCode, output } = await fetchWith();
    expect(exitCode, `Fetcher crashed:\n${output}`).toBe(0);
  }, 180_000);

  it('every fixture job is classified and sent', async () => {
    const { jobs, events } = await fetchWith();
    expect(events).not.toContain('schedulerSiteError');
    expect(events).not.toContain('scraperAuthWall');
    const sent = jobs.filter((j) => j.status === 'passed');
    expect(sent.length).toBeGreaterThanOrEqual(JOBS.length);
    for (const job of JOBS) {
      expect(
        sent.map((j) => j.title),
        `Expected to find title "${job.title}"`,
      ).toContain(job.title);
    }
  }, 180_000);
});

describe('deduplication across fetches', () => {
  it('submits nothing on a second fetch of the same listing', async () => {
    const first = await fetchWith();
    expect(first.exitCode).toBe(0);
    expect(first.jobs.length).toBeGreaterThan(0);
    const second: FetchOutcome = await fetchWith();
    expect(second.exitCode).toBe(0);
    expect(second.output).toMatch(/submitted 0 postings/);
    expect(second.jobs.map((j) => j.id).sort()).toEqual(first.jobs.map((j) => j.id).sort());
  }, 360_000);
});

describe('auth wall scenario', () => {
  it('reports the site as needing a login', async () => {
    const { events } = await fetchWith([`${suite.server.url}/scenarios/auth-wall`]);
    expect(events).toContain('scraperAuthWall');
  }, 180_000);
});

describe('bot challenge scenario', () => {
  it('reports the site as bot-blocked', async () => {
    const { events } = await fetchWith([`${suite.server.url}/scenarios/bot-challenge`]);
    expect(events).toContain('scraperSiteBotBlocked');
  }, 180_000);
});

describe('error page scenario', () => {
  it('reports a site error for a 500-style page', async () => {
    const { events } = await fetchWith([`${suite.server.url}/scenarios/error`]);
    expect(events).toContain('schedulerSiteError');
  }, 180_000);
});

describe('a browser already running on the profile dir', () => {
  // What a wedged or killed run leaves behind, and what a run whose CDP socket
  // died walks into: SeleniumBase picked that browser's port, so nothing on
  // disk says where it is, and Chrome refuses a second instance on the profile.
  // The launch then never returns — the sidecar reads one command at a time, so
  // every later launch dies behind it — and the next run cannot start at all.
  it('adopts it instead of launching a second one over it', async () => {
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-e2e-profile-'));
    const holder = holdProfile(profileDir);
    try {
      await holder.ready;
      const { exitCode, events, output } = await fetchWith([], {
        CHROME_USER_DATA_DIR: profileDir,
      });
      expect(events, `Run never finished:\n${output}`).toContain('schedulerDone');
      expect(exitCode).toBe(0);
      // Not just "the run worked": a holder that died would let an ordinary
      // launch succeed and look identical from the outside.
      expect(output).toMatch(/adopting the browser already on/);
    } finally {
      // The sidecar watches its owner's pid, so the browser goes with it.
      await releaseProfile(holder, profileDir);
    }
  }, 300_000);
});
