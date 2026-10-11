/**
 * Indeed as served since 2026-09-20: hashed React Native Web classes, the
 * description in `.simple-job-description-html` and in JSON-LD. Every search
 * shares the path /jobs, and on 2026-09-23 two searches running at once drove
 * one tab: each read the same results and the other search's were never read.
 * The first search's page here stays loading until the second is requested,
 * so the two always overlap.
 */

import type { Express } from 'express';
import { description, jobPostingJsonLd, onHost, page } from './html.js';
import type { Posting } from './html.js';

export const INDEED_HOST = 'indeed.com.localhost';

export const INDEED_SEARCHES: Record<'alpha' | 'beta', Posting[]> = {
  alpha: [
    { id: 'e2ealpha01', title: 'Senior React Engineer', company: 'Brightline Health' },
    { id: 'e2ealpha02', title: 'Frontend Platform Engineer', company: 'Quarry Analytics' },
  ],
  beta: [
    { id: 'e2ebeta001', title: 'Full Stack Developer (TypeScript)', company: 'Tidewater' },
    { id: 'e2ebeta002', title: 'UI Engineer, Web Platform', company: 'Copperleaf' },
  ],
};

/** A posting served without JSON-LD, so only the rendered block carries it. */
export const INDEED_WITHOUT_JSON_LD = 'e2ebeta002';

const HOLD_TIMEOUT_MS = 25_000;

let releaseHold: (by: 'beta') => void = () => {};
let hold: Promise<'beta' | 'timeout'> = Promise.resolve('timeout');

/** How the held page was let go, by the second search's request or the timeout, and when. */
export const indeedOverlap = { releasedBy: '' as '' | 'beta' | 'timeout', heldMs: 0 };

export function resetIndeedScenario(): void {
  indeedOverlap.releasedBy = '';
  indeedOverlap.heldMs = 0;
  hold = new Promise((resolve) => (releaseHold = resolve));
}

const all = (): Posting[] => [...INDEED_SEARCHES.alpha, ...INDEED_SEARCHES.beta];

function detailPage(p: Posting): string {
  const body =
    '<div data-testid="viewjob-main-content"><div data-testid="desktop-job-header">' +
    `<div data-testid="company-info-title-row"><h5 dir="ltr" class="css-146c3p1 r-1xnzce8" data-testid="vj-job-title">${p.title}</h5></div>` +
    '<div data-testid="company-info-metadata"><div><div>' +
    `<a dir="ltr" class="css-1jxf684" href="/cmp/${p.company}">${p.company}</a></div>` +
    '<div dir="ltr" class="css-146c3p1">Atlanta, GA 30308</div><div dir="ltr" class="css-146c3p1">Remote</div></div></div>' +
    '</div><div data-testid="viewjob-job-content">' +
    '<h4 dir="ltr" class="css-146c3p1 r-1xnzce8" data-testid="vj-job-description-heading">Full job description</h4>' +
    `<div class="react-native-html-content simple-job-description-html"><p>${description(p)}</p></div>` +
    '</div></div>';
  const head =
    p.id === INDEED_WITHOUT_JSON_LD
      ? ''
      : jobPostingJsonLd(p, {
          jobLocation: {
            '@type': 'Place',
            address: { '@type': 'PostalAddress', addressLocality: 'Atlanta', addressRegion: 'GA' },
          },
        });
  return page(`${p.title} - Remote - Indeed.com`, body, head);
}

export function registerIndeed(app: Express): void {
  app.get(
    '/jobs',
    onHost(INDEED_HOST, (req, res) => {
      const search = req.query.q === 'beta' ? 'beta' : 'alpha';
      if (search === 'beta') releaseHold('beta');
      const cards = INDEED_SEARCHES[search]
        .map(
          (p) => `<li><a href="/rc/clk?jk=${p.id}&amp;fccid=e2e">${p.title}</a> ${p.company}</li>`,
        )
        .join('');
      // Only the first search's page waits on the second, which is the overlap.
      const held = search === 'alpha' ? '<img src="/e2e/hold.gif" alt="">' : '';
      res
        .type('html')
        .end(
          page(
            `${search} jobs in Remote | Indeed`,
            `<ul id="mosaic-jobResults">${cards}</ul>${held}`,
          ),
        );
    }),
  );

  app.get(
    '/e2e/hold.gif',
    onHost(INDEED_HOST, async (_req, res) => {
      const heldAt = Date.now();
      // Timed from this request, not from the reset: on the Windows VM the run took longer than
      // the whole hold to reach this page, which then was never held (2026-10-11).
      const timeout = new Promise<'timeout'>((resolve) =>
        setTimeout(() => resolve('timeout'), HOLD_TIMEOUT_MS).unref(),
      );
      indeedOverlap.releasedBy = await Promise.race([hold, timeout]);
      indeedOverlap.heldMs = Date.now() - heldAt;
      res.status(204).end();
    }),
  );

  app.get(
    '/viewjob',
    onHost(INDEED_HOST, (req, res) => {
      const p = all().find((x) => x.id === req.query.jk);
      if (!p) return void res.status(404).end();
      res.type('html').end(detailPage(p));
    }),
  );
}
