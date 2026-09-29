/**
 * Boards the generic handler reads, each shaped like a failure a real run hit.
 * Challenge state is kept here per URL rather than in a cookie: the main
 * browser's profile outlives a test, so a cookie would skip the challenge on
 * every run after the first.
 */

import type { Express, Request, Response } from 'express';
import { description, jobPostingJsonLd, onHost, origin, page, sleep } from './html.js';
import type { Posting } from './html.js';

const posting = (id: string, title: string, company: string): Posting => ({ id, title, company });

function postingPage(p: Posting): string {
  return page(
    `${p.title} at ${p.company}`,
    `<article><h1>${p.title}</h1><p>${p.company}</p><p>${description(p)}</p></article>`,
    jobPostingJsonLd(p),
  );
}

function listPage(title: string, links: Array<{ href: string; text: string }>): string {
  const items = links.map((l) => `<li><a href="${l.href}">${l.text}</a></li>`).join('');
  return page(title, `<h1>${title}</h1><ul>${items}</ul>`);
}

// ── Challenges on detail pages ───────────────────────────────────────────────

/** Cloudflare's interstitial copy, which the bot verdict reads as a challenge. */
const challengePage = (reloadAfterMs: number | null): string =>
  page(
    'Just a moment...',
    '<h1>Just a moment...</h1><p>Checking your browser before accessing the site.</p>' +
      '<p>Verify you are human by completing the action below.</p>' +
      (reloadAfterMs === null
        ? ''
        : `<script>setTimeout(() => location.reload(), ${reloadAfterMs});</script>`),
  );

/** After the fetcher's idle wait, so the challenge is still up when it looks. */
export const CHALLENGE_LIFT_MS = 4000;

export const INTERSTITIAL_POSTINGS = {
  /** One pass, then the posting. */
  once: posting('30001', 'Senior Frontend Engineer, Checkout', 'Parcel Works'),
  /** Indeed's shape: the challenge comes back for a second pass first. */
  twice: posting('30002', 'Frontend Engineer, Billing', 'Ledgerly'),
};
export const WALLED_POSTING = posting('31001', 'React Developer, Internal Tools', 'Stonewall');

const challengeVisits = new Map<string, number>();

function passesFor(id: string): number {
  if (id === INTERSTITIAL_POSTINGS.twice.id) return 2;
  if (id === WALLED_POSTING.id) return Number.POSITIVE_INFINITY;
  return 1;
}

// ── Redirects, reposts, the fetch cap, late lists ────────────────────────────

export const REDIRECTED_POSTING = posting('32001', 'Frontend Engineer, Search', 'Findwell');

/** One posting, listed under a different address on each of two boards. */
export const REPOSTED_POSTING = posting('33001', 'Senior Frontend Engineer, Maps', 'Cartograph');

export const CAPPED_POSTINGS = [1, 2, 3, 4, 5].map((n) =>
  posting(`3400${n}`, `Frontend Engineer ${n}, Platform`, `Capstone ${n}`),
);

export const LATE_LIST_POSTINGS = [
  posting('35001', 'Frontend Engineer, Onboarding', 'Latebloom'),
  posting('35002', 'Senior UI Engineer, Editor', 'Latebloom'),
];

/** A board that lists no job at all, on a host of its own so its streak is its own. */
export const QUIET_BOARD_HOST = 'quiet-board.localhost';

const byId = new Map(
  [
    ...Object.values(INTERSTITIAL_POSTINGS),
    WALLED_POSTING,
    REDIRECTED_POSTING,
    REPOSTED_POSTING,
    ...CAPPED_POSTINGS,
    ...LATE_LIST_POSTINGS,
  ].map((p) => [p.id, p]),
);

export function resetPitfalls(): void {
  challengeVisits.clear();
}

function sendPosting(res: Response, id: string): void {
  const p = byId.get(id);
  if (!p) return void res.status(404).end();
  res.type('html').end(postingPage(p));
}

const postingRoute = (req: Request<{ id: string }>, res: Response) =>
  sendPosting(res, req.params.id);

export function registerPitfalls(app: Express): void {
  app.get('/pitfalls/challenge/jobs', (req, res) => {
    const links = [...Object.values(INTERSTITIAL_POSTINGS), WALLED_POSTING].map((p) => ({
      href: `${origin(req)}/pitfalls/challenge/jobs/${p.id}`,
      text: p.title,
    }));
    res.type('html').end(listPage('Open positions behind a challenge', links));
  });

  app.get('/pitfalls/challenge/jobs/:id', (req, res) => {
    const seen = challengeVisits.get(req.path) ?? 0;
    challengeVisits.set(req.path, seen + 1);
    if (seen < passesFor(req.params.id)) {
      const lifts = Number.isFinite(passesFor(req.params.id));
      return void res.type('html').end(challengePage(lifts ? CHALLENGE_LIFT_MS : null));
    }
    sendPosting(res, req.params.id);
  });

  app.get('/pitfalls/redirect/jobs', (req, res) => {
    const href = `${origin(req)}/pitfalls/redirect/go/${REDIRECTED_POSTING.id}`;
    res.type('html').end(listPage('Open positions', [{ href, text: REDIRECTED_POSTING.title }]));
  });
  app.get('/pitfalls/redirect/go/:id', (req, res) => {
    res.redirect(302, `/pitfalls/redirect/postings/${req.params.id}`);
  });
  app.get('/pitfalls/redirect/postings/:id', postingRoute);

  app.get('/pitfalls/boards/a/jobs', (req, res) => {
    const href = `${origin(req)}/pitfalls/boards/a/jobs/${REPOSTED_POSTING.id}`;
    res.type('html').end(listPage('Board A', [{ href, text: REPOSTED_POSTING.title }]));
  });
  app.get('/pitfalls/boards/b/jobs', (req, res) => {
    const href = `${origin(req)}/pitfalls/boards/b/postings/${REPOSTED_POSTING.id}-senior-frontend`;
    res.type('html').end(listPage('Board B', [{ href, text: REPOSTED_POSTING.title }]));
  });
  app.get('/pitfalls/boards/a/jobs/:id', postingRoute);
  app.get('/pitfalls/boards/b/postings/:slug', (req, res) => {
    sendPosting(res, req.params.slug.split('-')[0]);
  });

  app.get('/pitfalls/capped/jobs', (req, res) => {
    const links = CAPPED_POSTINGS.map((p) => ({
      href: `${origin(req)}/pitfalls/capped/jobs/${p.id}`,
      text: p.title,
    }));
    res.type('html').end(listPage('Newest first', links));
  });
  app.get('/pitfalls/capped/jobs/:id', postingRoute);

  // The links arrive over a request after load, as a hydrating list's do.
  app.get('/pitfalls/late-list/jobs', (_req, res) => {
    res
      .type('html')
      .end(
        page(
          'Open positions',
          '<h1>Open positions</h1><ul id="list"></ul><script>' +
            "setTimeout(async () => { document.getElementById('list').innerHTML = " +
            "await (await fetch('/pitfalls/late-list/items')).text(); }, 800);</script>",
        ),
      );
  });
  app.get('/pitfalls/late-list/items', async (req, res) => {
    await sleep(1200);
    res
      .type('html')
      .end(
        LATE_LIST_POSTINGS.map(
          (p) => `<li><a href="${origin(req)}/pitfalls/late-list/jobs/${p.id}">${p.title}</a></li>`,
        ).join(''),
      );
  });
  app.get('/pitfalls/late-list/jobs/:id', postingRoute);

  app.get(
    '/jobs',
    onHost(QUIET_BOARD_HOST, (_req, res) => {
      res
        .type('html')
        .end(page('No open positions', '<h1>No open positions</h1><p>Check back soon.</p>'));
    }),
  );
}
