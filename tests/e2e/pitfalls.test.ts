/**
 * Failures real runs hit, each reproduced on a board the generic handler reads.
 * Every test names the incident it guards, so a red one says which came back.
 */

import { describe, it, expect } from 'vitest';
import type { JobDetail } from '@postingwatch/api/contract';
import { runFetch, useSuite } from './harness.js';
import {
  BLACKLISTED_LINK,
  BLACKLISTED_PATH,
  CAPPED_POSTINGS,
  CROSS_SITE_POSTINGS,
  FILE_LINK,
  INTERSTITIAL_POSTINGS,
  LATE_LIST_POSTINGS,
  LISTED_BESIDE_BLACKLISTED,
  STALLED_SCRIPT_POSTINGS,
  PLAIN_TEXT_POSTING,
  REDIRECTED_POSTING,
  REPOSTED_POSTING,
  SVG_LINK_POSTING,
  UPLOADS_LINK,
  UPLOADS_PATTERN,
  WALLED_POSTING,
  blacklistedRequests,
  crossSiteHosts,
  plainTextLines,
  resetPitfalls,
  stalledScript,
} from './scenarios/pitfalls.js';

const suite = useSuite(resetPitfalls);

const on = (pathname: string) => `${suite.server.url}${pathname}`;

describe('a detail page behind a challenge', () => {
  // Indeed re-flashes its captcha for a second pass before the real page, which
  // a single "is it gone yet" check reads as solved while it is back up.
  it('reads the posting once the interstitial lifts, after one pass or two', async () => {
    const { jobs } = await runFetch(suite.api, [on('/pitfalls/challenge/jobs')]);

    for (const p of Object.values(INTERSTITIAL_POSTINGS)) {
      const job = jobs.find((j) => j.url.endsWith(`/pitfalls/challenge/jobs/${p.id}`));
      expect(job?.title, `${p.title} was not read`).toBe(p.title);
      expect(job?.reason).not.toBe('bot-challenge');
    }
  });

  it('records a posting whose challenge never lifts as bot-blocked, and finishes', async () => {
    const { jobs, events } = await runFetch(suite.api, [on('/pitfalls/challenge/jobs')]);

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
    const first = await runFetch(suite.api, [on('/pitfalls/redirect/jobs')]);
    const job = first.jobs.find((j) => j.title === REDIRECTED_POSTING.title);
    expect(job?.urls).toEqual(
      expect.arrayContaining([
        on(`/pitfalls/redirect/go/${REDIRECTED_POSTING.id}`),
        on(`/pitfalls/redirect/postings/${REDIRECTED_POSTING.id}`),
      ]),
    );

    const second = await runFetch(suite.api, [on('/pitfalls/redirect/jobs')]);
    expect(second.output).toMatch(/submitted 0 postings/);
  });
});

describe('one posting listed on two boards under different addresses', () => {
  it('is kept once, holding both addresses', async () => {
    const { jobs } = await runFetch(suite.api, [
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

    expect(capped((await runFetch(suite.api, [on('/pitfalls/capped/jobs')], env)).jobs)).toBe(2);
    expect(capped((await runFetch(suite.api, [on('/pitfalls/capped/jobs')], env)).jobs)).toBe(4);
    expect(capped((await runFetch(suite.api, [on('/pitfalls/capped/jobs')], env)).jobs)).toBe(5);
  });
});

describe('postings on sites of their own, read in turn by one tab', () => {
  // 2026-09-29 to 10-01: Google's results and remotefrontendjobs' links, each on another site,
  // were stored as empty pages that load fine in a browser. A page with frames after one with
  // fewer is the shape that read empty. One worker, so a single tab takes them in listing order.
  it('reads every posting, frames or not', async () => {
    const { jobs } = await runFetch(suite.api, [on('/pitfalls/cross-site/jobs')], {
      FETCH_WORKERS: '1',
    });

    expect(new Set(crossSiteHosts).size, 'the postings were not each on a site of its own').toBe(
      CROSS_SITE_POSTINGS.length,
    );
    for (const p of CROSS_SITE_POSTINGS) {
      const listed = `/pitfalls/cross-site/jobs/${p.id}`;
      const job = jobs.find((j) => j.urls.some((u) => u.endsWith(listed)));
      expect(job?.title, `${p.title} was not read: ${JSON.stringify(job)}`).toBe(p.title);
    }
  });
});

describe('a posting whose icons are links inside an inline SVG', () => {
  // 2026-10-01: Merck's posting was stored as an empty page. An <a> inside <svg> holds its
  // href as an SVGAnimatedString, and the page extractor called a string method on it.
  it('reads the posting', async () => {
    const { jobs } = await runFetch(suite.api, [on('/pitfalls/svg-link/jobs')]);

    const listed = `/pitfalls/svg-link/jobs/${SVG_LINK_POSTING.id}`;
    const job = jobs.find((j) => j.urls.some((u) => u.endsWith(listed)));
    expect(job?.title, `not read: ${JSON.stringify(job)}`).toBe(SVG_LINK_POSTING.title);
  });
});

describe('a posting whose JSON-LD description is plain text', () => {
  // 2026-10-02: remotejobs.org's postings showed as one paragraph in the dashboard. The page
  // body here is one paragraph too, so only the JSON-LD's text can give these lines.
  it('keeps its paragraphs and its list', async () => {
    const { jobs } = await runFetch(suite.api, [on('/pitfalls/plain-text/jobs')]);

    const listed = `/pitfalls/plain-text/jobs/${PLAIN_TEXT_POSTING.id}`;
    const job = jobs.find((j) => j.urls.some((u) => u.endsWith(listed)));
    expect(job?.title, `not read: ${JSON.stringify(job)}`).toBe(PLAIN_TEXT_POSTING.title);
    const { facts } = await suite.api.json<JobDetail>(`/api/jobs/${job!.id}`);
    // List markers as "- ", so the check holds the structure and not the writer's spacing.
    const lines = (facts.description ?? '')
      .split('\n')
      .map((l) => l.trim().replace(/^[-*+]\s+/, '- '))
      .filter(Boolean);
    expect(lines, JSON.stringify(facts)).toEqual(plainTextLines(PLAIN_TEXT_POSTING));
  });
});

describe('a list page whose only script stalls past the network wait', () => {
  // 2026-10-15: whoishiring.io's bundle stalled, the list read 0 chars, and the site was given up.
  it('is loaded once more rather than given up as an empty page', async () => {
    const outcome = await runFetch(suite.api, [on('/pitfalls/stalled-script/jobs')]);

    // The first load did stall before the app drew, or the result below says nothing.
    // The wait names what it stalled on, which is how this was found.
    expect(
      outcome.messages.some((m) =>
        /waitForNetworkIdle: stalled .*1 pending: .*\/pitfalls\/stalled-script\/app\.js/.test(m),
      ),
    ).toBe(true);
    expect(stalledScript.requests).toBe(2);
    expect(outcome.output).not.toContain('Empty page content');
    expect(outcome.jobs.map((j) => j.title)).toEqual(
      expect.arrayContaining(STALLED_SCRIPT_POSTINGS.map((p) => p.title)),
    );
  });
});

describe('a list page that renders its links after a request', () => {
  it('waits for the links rather than reading an empty list', async () => {
    const outcome = await runFetch(suite.api, [on('/pitfalls/late-list/jobs')]);

    expect(outcome.jobs.map((j) => j.title)).toEqual(
      expect.arrayContaining(LATE_LIST_POSTINGS.map((p) => p.title)),
    );
  });
});

describe('a board linking a posting beside links never to be fetched', () => {
  it('asks for none of them, a PDF with no entry naming it, and still reads the posting', async () => {
    const entry = `localhost${BLACKLISTED_PATH}`;
    const outcome = await runFetch(suite.api, [on('/pitfalls/blacklisted/jobs')], {
      BLACKLISTED_URLS: `${entry}, ${UPLOADS_PATTERN}`,
    });

    const listed = `/pitfalls/blacklisted/jobs/${LISTED_BESIDE_BLACKLISTED.id}`;
    const job = outcome.jobs.find((j) => j.urls.some((u) => u.endsWith(listed)));
    expect(job?.title, 'the posting beside them was not read').toBe(
      LISTED_BESIDE_BLACKLISTED.title,
    );
    expect(blacklistedRequests).toEqual([]);
    const skipped = [BLACKLISTED_LINK, UPLOADS_LINK, FILE_LINK];
    expect(
      outcome.jobs.filter((j) => j.urls.some((u) => skipped.some((s) => u.endsWith(s)))),
    ).toEqual([]);
    expect(outcome.messages).toEqual(
      expect.arrayContaining([
        `[scraper]   listed link skipped, on BLACKLISTED_URLS (${entry}): ${on(BLACKLISTED_LINK)}`,
        `[scraper]   listed link skipped, on BLACKLISTED_URLS (${UPLOADS_PATTERN}): ${on(UPLOADS_LINK)}`,
        `[scraper]   listed link skipped, a .pdf file, not a page: ${on(FILE_LINK)}`,
      ]),
    );
  });
});
