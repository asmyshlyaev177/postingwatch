/**
 * Bot walls in the shapes real sites served the PostingWatch browser on 2026-09-29. A block is
 * dropped at once, a challenge gets its solve, and a posting that only mentions one is read.
 */

import { describe, it, expect } from 'vitest';
import { SITE_PROBLEMS } from '@postingwatch/core/health/site-problems';
import { healthOf, runFetch, useSuite } from './harness.js';
import {
  BLOCKED_BOARD_HOST,
  BLOCKED_POSTINGS,
  CAPTCHA_FORM_POSTING,
  VERIFY_POSTINGS,
  resetBotWalls,
  visitsTo,
} from './scenarios/bot-walls.js';

const suite = useSuite(resetBotWalls);

const on = (pathname: string) => `${suite.server.url}${pathname}`;

/** A wait for a solve: the detection that starts one, the solver, the manual fallback. */
const solveLines = (messages: string[]) =>
  messages.filter((m) => /\[bot-bypass\] (challenge detected|solver|manual mode)/.test(m));

describe('a detail page behind a block', () => {
  // Cloudflare (sqlink.com), Akamai (stepstone.de) and Wordfence blocks went through as
  // postings: 35 dropped as no-keywords from 2026-09-20 to 09-29, one sent to the model.
  it('is dropped as a block at once, while a posting beside it is read', async () => {
    const { jobs, messages } = await runFetch(suite.api, [on('/bot-walls/blocks/jobs')]);

    const read = jobs.find(
      (j) => j.url === on(`/bot-walls/blocks/jobs/${CAPTCHA_FORM_POSTING.id}`),
    );
    expect(read?.title, 'the run read the board').toBe(CAPTCHA_FORM_POSTING.title);
    // Its apply form has a captcha frame and says "not a robot": still a posting.
    expect(read?.reason ?? '').not.toMatch(/^bot-/);
    for (const [vendor, p] of Object.entries(BLOCKED_POSTINGS)) {
      const job = jobs.find((j) => j.url === on(`/bot-walls/blocks/jobs/${p.id}`));
      expect(job?.reason, vendor).toBe('bot-block');
    }
    // Nothing on a block can be solved, so nothing may wait for a solve.
    expect(solveLines(messages)).toEqual([]);
  });
});

describe('a detail page behind a /verify interstitial', () => {
  // AmbitionBox answered a posting with its own checkbox page at /verify (2026-09-29). Read
  // as a posting, it was dropped as no-keywords and its /verify address went on record,
  // where every later posting landing on that page would have matched it as known.
  it('reads the posting once the wall lifts, and records one that never does as a challenge', async () => {
    const { jobs } = await runFetch(suite.api, [on('/bot-walls/verify/jobs')]);
    expect(visitsTo('/bot-walls/verify'), 'both postings met the wall').toBe(2);

    const lifted = jobs.find(
      (j) => j.url === on(`/bot-walls/verify/jobs/${VERIFY_POSTINGS.lifts.id}`),
    );
    expect(visitsTo('/bot-walls/verify/pass'), 'the wall lifted').toBe(1);
    expect(lifted?.title).toBe(VERIFY_POSTINGS.lifts.title);

    const held = on(`/bot-walls/verify/jobs/${VERIFY_POSTINGS.holds.id}`);
    const walled = jobs.find((j) => j.url === held);
    expect(walled?.reason).toBe('bot-challenge');
    expect(walled?.urls).toEqual([held]);
  });
});

describe('a listing behind a block', () => {
  // The same Cloudflare block, met on a board's own list page.
  it('is named a bot wall in site health, with no wait for a solve', async () => {
    const port = new URL(suite.server.url).port;
    const result = await runFetch(suite.api, [
      `http://${BLOCKED_BOARD_HOST}:${port}/bot-walls/list`,
    ]);

    expect(visitsTo('/bot-walls/list'), 'the run reached the listing').toBe(1);
    expect(healthOf(result, BLOCKED_BOARD_HOST).problems).toEqual([SITE_PROBLEMS.botWall]);
    expect(solveLines(result.messages)).toEqual([]);
  });
});
