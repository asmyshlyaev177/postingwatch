/**
 * Failures real runs hit, each reproduced on a board the generic handler reads.
 * Every test names the incident it guards, so a red one says which came back.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { SITE_PROBLEMS } from '@jobbot/core/health/site-problems';
import { createTestServer } from './server.js';
import type { TestServer } from './server.js';
import {
  healthOf,
  openTabs,
  runFetch,
  startApi,
  startFakeTelegram,
  startSuiteBrowser,
  telegramEnv,
  waitFor,
} from './harness.js';
import type { Api, SuiteBrowser } from './harness.js';
import {
  CAPPED_POSTINGS,
  INTERSTITIAL_POSTINGS,
  LATE_LIST_POSTINGS,
  QUIET_BOARD_HOST,
  REDIRECTED_POSTING,
  REPOSTED_POSTING,
  WALLED_POSTING,
  resetPitfalls,
} from './scenarios/pitfalls.js';

let server: TestServer;
let browser: SuiteBrowser;
let api: Api;

const on = (pathname: string) => `${server.url}${pathname}`;

beforeAll(async () => {
  [server, browser] = await Promise.all([createTestServer(), startSuiteBrowser()]);
}, 120_000);
afterAll(async () => {
  await browser?.stop();
  await server?.close();
});
beforeEach(async () => {
  resetPitfalls();
  api = await startApi(browser);
}, 60_000);
afterEach(() => api?.stop());

describe('a detail page behind a challenge', () => {
  // Indeed re-flashes its captcha for a second pass before the real page, which
  // a single "is it gone yet" check reads as solved while it is back up.
  it('reads the posting once the interstitial lifts, after one pass or two', async () => {
    const { jobs } = await runFetch(api, [on('/pitfalls/challenge/jobs')]);

    for (const p of Object.values(INTERSTITIAL_POSTINGS)) {
      const job = jobs.find((j) => j.url.endsWith(`/pitfalls/challenge/jobs/${p.id}`));
      expect(job?.title, `${p.title} was not read`).toBe(p.title);
      expect(job?.reason).not.toBe('bot-challenge');
    }
  });

  it('records a posting whose challenge never lifts as bot-blocked, and finishes', async () => {
    const { jobs, events } = await runFetch(api, [on('/pitfalls/challenge/jobs')]);

    const walled = jobs.find((j) =>
      j.url.endsWith(`/pitfalls/challenge/jobs/${WALLED_POSTING.id}`),
    );
    expect(walled?.status).toBe('dropped');
    expect(walled?.reason).toBe('bot-challenge');
    expect(events).toContain('schedulerDone');
  });
});

describe('a posting that redirects to its landing page', () => {
  it('keeps both addresses, so the next fetch submits nothing', async () => {
    const first = await runFetch(api, [on('/pitfalls/redirect/jobs')]);
    const job = first.jobs.find((j) => j.title === REDIRECTED_POSTING.title);
    expect(job?.urls).toEqual(
      expect.arrayContaining([
        on(`/pitfalls/redirect/go/${REDIRECTED_POSTING.id}`),
        on(`/pitfalls/redirect/postings/${REDIRECTED_POSTING.id}`),
      ]),
    );

    const second = await runFetch(api, [on('/pitfalls/redirect/jobs')]);
    expect(second.output).toMatch(/submitted 0 postings/);
  });
});

describe('one posting listed on two boards under different addresses', () => {
  it('is kept once, holding both addresses', async () => {
    const { jobs } = await runFetch(api, [
      on('/pitfalls/boards/a/jobs'),
      on('/pitfalls/boards/b/jobs'),
    ]);

    const copies = jobs.filter((j) => j.title === REPOSTED_POSTING.title);
    expect(copies).toHaveLength(1);
    expect(copies[0].urls).toHaveLength(2);
  });
});

describe('a board listing more postings than the fetch cap', () => {
  // Each run takes the newest it has not seen. Until 2026-09-23 the API held the
  // links over the cap claimed for six hours, and the second run found none.
  it('fetches up to the cap per run and the rest on later runs', async () => {
    const capped = (jobs: { title: string | null }[]) =>
      jobs.filter((j) => CAPPED_POSTINGS.some((p) => p.title === j.title)).length;
    const env = { MAX_DETAIL_FETCHES: '2' };

    expect(capped((await runFetch(api, [on('/pitfalls/capped/jobs')], env)).jobs)).toBe(2);
    expect(capped((await runFetch(api, [on('/pitfalls/capped/jobs')], env)).jobs)).toBe(4);
    expect(capped((await runFetch(api, [on('/pitfalls/capped/jobs')], env)).jobs)).toBe(5);
  });
});

describe('a list page that renders its links after a request', () => {
  it('waits for the links rather than reading an empty list', async () => {
    const outcome = await runFetch(api, [on('/pitfalls/late-list/jobs')]);

    expect(outcome.jobs.map((j) => j.title)).toEqual(
      expect.arrayContaining(LATE_LIST_POSTINGS.map((p) => p.title)),
    );
  });
});

describe('a board that lists nothing', () => {
  // The streak is what flags a broken list parser: no error, just zero links.
  it('is flagged in site health after two empty runs, and not after one', async () => {
    const quiet = `http://${QUIET_BOARD_HOST}:${new URL(server.url).port}/jobs`;

    const once = await runFetch(api, [quiet]);
    expect(healthOf(once, QUIET_BOARD_HOST).problems).toEqual([]);

    const twice = await runFetch(api, [quiet]);
    expect(healthOf(twice, QUIET_BOARD_HOST).problems).toContain(SITE_PROBLEMS.noJobLinks);
  });
});

describe('walls a run hits', () => {
  // A run that hung never sent the four login walls it met (2026-09-20); one that
  // finishes reports them in the digest beside its postings.
  it('reach the Telegram digest beside the postings', async () => {
    const telegram = await startFakeTelegram();
    try {
      api.stop();
      api = await startApi(browser, telegramEnv(telegram));
      const port = new URL(server.url).port;
      await runFetch(api, [
        on('/pitfalls/redirect/jobs'),
        `http://login-wall.localhost:${port}/scenarios/auth-wall`,
        `http://captcha.localhost:${port}/scenarios/bot-challenge`,
      ]);

      const sent = await waitFor(
        async () => telegram.calls.filter((c) => c.method === 'sendMessage'),
        (calls) => calls.length > 0,
      );
      expect(sent).toHaveLength(1);
      expect(sent[0].text).toContain(REDIRECTED_POSTING.title);
      expect(sent[0].text).toMatch(/Login Required[\s\S]*login-wall\.localhost/);
      expect(sent[0].text).toMatch(/Bot Protection[\s\S]*captcha\.localhost/);
    } finally {
      await telegram.close();
    }
  });

  // Walls reached only the digest (2026-09-27): site health read Indeed as fine
  // while every one of its searches landed on a login page.
  it('are named in site health until a fetch gets past them', async () => {
    const port = new URL(server.url).port;
    const walled = await runFetch(api, [
      `http://login-wall.localhost:${port}/scenarios/auth-wall`,
      `http://captcha.localhost:${port}/scenarios/bot-challenge`,
    ]);
    expect(healthOf(walled, 'login-wall.localhost').problems).toEqual([SITE_PROBLEMS.authWall]);
    expect(healthOf(walled, 'login-wall.localhost').listing?.wall?.kind).toBe('auth');
    expect(healthOf(walled, 'captcha.localhost').problems).toEqual([SITE_PROBLEMS.botWall]);

    const through = await runFetch(api, [`http://login-wall.localhost:${port}/generic/jobs`]);
    // The precondition: this time the board on that host was read.
    expect(through.jobs.some((j) => j.site === 'login-wall.localhost')).toBe(true);
    const cleared = healthOf(through, 'login-wall.localhost');
    expect(cleared.listing?.wall).toBeUndefined();
    expect(cleared.problems).not.toContain(SITE_PROBLEMS.authWall);
  });
});

describe('tabs after a run', () => {
  it('leaves none of its own open in the main browser', async () => {
    await runFetch(api, [on('/pitfalls/challenge/jobs'), on('/pitfalls/late-list/jobs')]);

    const port = new URL(server.url).port;
    expect((await openTabs(browser.profileDir)).filter((u) => u.includes(`:${port}/`))).toEqual([]);
  });
});
