/**
 * What a run reports about boards it could not read, and what it leaves behind: failures
 * real runs hit, as in pitfalls.test.ts, split from it so the two run side by side.
 */

import { describe, it, expect } from 'vitest';
import { SITE_PROBLEMS } from '@postingwatch/core/health/site-problems';
import {
  healthOf,
  openTabs,
  runFetch,
  startApi,
  startFakeTelegram,
  telegramEnv,
  useSuite,
  waitFor,
} from './harness.js';
import { LINKEDIN_HOST, linkedinSearchUrl } from './scenarios/linkedin.js';
import { QUIET_BOARD_HOST, REDIRECTED_POSTING, resetPitfalls } from './scenarios/pitfalls.js';

const suite = useSuite(resetPitfalls);

const on = (pathname: string) => `${suite.server.url}${pathname}`;

describe('a board that lists nothing', () => {
  // The streak is what flags a broken list parser: no error, just zero links.
  it('is flagged in site health after two empty runs, and not after one', async () => {
    const quiet = `http://${QUIET_BOARD_HOST}:${new URL(suite.server.url).port}/jobs`;

    const once = await runFetch(suite.api, [quiet]);
    expect(healthOf(once, QUIET_BOARD_HOST).problems).toEqual([]);

    const twice = await runFetch(suite.api, [quiet]);
    expect(healthOf(twice, QUIET_BOARD_HOST).problems).toContain(SITE_PROBLEMS.noJobLinks);
  });
});

describe('walls a run hits', () => {
  // A run that hung never sent the four login walls it met (2026-09-20); one that
  // finishes reports them in the digest beside its postings.
  it('reach the Telegram digest beside the postings', async () => {
    const telegram = await startFakeTelegram();
    try {
      suite.api.stop();
      suite.api = await startApi(suite.browser, telegramEnv(telegram));
      const port = new URL(suite.server.url).port;
      await runFetch(suite.api, [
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
    const port = new URL(suite.server.url).port;
    const walled = await runFetch(suite.api, [
      `http://login-wall.localhost:${port}/scenarios/auth-wall`,
      `http://captcha.localhost:${port}/scenarios/bot-challenge`,
    ]);
    expect(healthOf(walled, 'login-wall.localhost').problems).toEqual([SITE_PROBLEMS.authWall]);
    expect(healthOf(walled, 'login-wall.localhost').listing?.wall?.kind).toBe('auth');
    expect(healthOf(walled, 'captcha.localhost').problems).toEqual([SITE_PROBLEMS.botWall]);

    const through = await runFetch(suite.api, [`http://login-wall.localhost:${port}/generic/jobs`]);
    // The precondition: this time the board on that host was read.
    expect(through.jobs.some((j) => j.site === 'login-wall.localhost')).toBe(true);
    const cleared = healthOf(through, 'login-wall.localhost');
    expect(cleared.listing?.wall).toBeUndefined();
    expect(cleared.problems).not.toContain(SITE_PROBLEMS.authWall);
  });
});

describe('a LinkedIn guest search bounced to the homepage', () => {
  // 2026-10-14: two bounces in a row read as "handler likely broken" in the dashboard,
  // and each spent five scroll passes on a page that had no job list.
  it('is a login wall in site health, after one scroll pass, run after run', async () => {
    const port = new URL(suite.server.url).port;
    const search = linkedinSearchUrl(port);

    // The log a run reads back holds every run of this API so far, one scroll line each.
    for (let run = 1; run <= 2; run++) {
      const outcome = await runFetch(suite.api, [search]);
      // The precondition: the handler ran and landed where LinkedIn sent it.
      const landedHome = `[scraper] Landed: http://${LINKEDIN_HOST}:${port}/ |`;
      expect(outcome.messages.filter((m) => m.startsWith(landedHome))).toHaveLength(run);
      expect(outcome.messages.filter((m) => m.startsWith('[linkedin-public] scroll'))).toEqual(
        Array(run).fill('[linkedin-public] scroll 1: 0 job ids'),
      );
      const health = healthOf(outcome, LINKEDIN_HOST);
      expect(health.problems).toEqual([SITE_PROBLEMS.authWall]);
      expect(health.listing?.zeroRuns).toBe(0);
    }
  });
});

describe('tabs after a run', () => {
  it('leaves none of its own open in the main browser', async () => {
    await runFetch(suite.api, [on('/pitfalls/challenge/jobs'), on('/pitfalls/late-list/jobs')]);

    const port = new URL(suite.server.url).port;
    expect(
      (await openTabs(suite.browser.profileDir)).filter((u) => u.includes(`:${port}/`)),
    ).toEqual([]);
  });
});
