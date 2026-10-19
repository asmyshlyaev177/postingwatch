/**
 * Boards the generic handler reads, each shaped like a failure a real run hit.
 * Challenge state is kept here per URL rather than in a cookie: the main
 * browser's profile outlives a test, so a cookie would skip the challenge on
 * every run after the first.
 */

import type { Express, Request, RequestHandler, Response } from 'express';
import { description, jobPostingJsonLd, onHost, origin, page, sleep } from './html.js';
import type { Posting } from './html.js';

const posting = (id: string, title: string, company: string): Posting => ({ id, title, company });

function postingPage(p: Posting, frames = '', head = jobPostingJsonLd(p)): string {
  return page(
    `${p.title} at ${p.company}`,
    `<article><h1>${p.title}</h1><p>${p.company}</p><p>${description(p)}</p></article>${frames}`,
    head,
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

export const STALLED_SCRIPT_POSTINGS = [
  posting('36003', 'Frontend Engineer, Map Search', 'Slowcdn'),
  posting('36002', 'React Developer, Saved Searches', 'Slowcdn'),
];
// Past the network wait's 5 s stall limit, so the first load reads before the app has drawn.
const SCRIPT_STALL_MS = 8000;
/** How often the stalled board's script was asked for; the first answer is the one held. */
export const stalledScript = { requests: 0 };

/** A board that lists no job at all, on a host of its own so its streak is its own. */
export const QUIET_BOARD_HOST = 'quiet-board.localhost';

// ── Postings on sites of their own, read in turn by one tab ──────────────────

/** Each on a host of its own, so every move between them swaps the tab's renderer process. */
export const CROSS_SITE_POSTINGS = [1, 2, 3, 4].map((n) =>
  posting(`3600${n}`, `Frontend Engineer ${n}, Careers Site`, `Tallbrook ${n}`),
);

/** Every other posting carries blank frames, the kind analytics and consent scripts add. */
const CROSS_SITE_FRAMES = 3;

/** The host each posting was served on, in the order the run asked for them. */
export const crossSiteHosts: string[] = [];

const crossSiteHref = (req: Request, p: Posting): string => {
  const url = new URL(`/pitfalls/cross-site/jobs/${p.id}`, origin(req));
  url.hostname = `careers-${p.id}.localhost`;
  return url.href;
};

// ── A posting whose icons are links inside an inline SVG ─────────────────────

/** Merck's Phenom page has its icons as `<a>` inside `<svg>`, whose `href` is not a string. */
export const SVG_LINK_POSTING = posting(
  '37001',
  'Senior Frontend Engineer, Design Tools',
  'Inkwell Atlas',
);

const SVG_LINK_ICON =
  '<svg width="16" height="16"><a href="https://share.localhost/posting"><circle cx="8" cy="8" r="8"/></a></svg>';

// ── A posting whose JSON-LD description is plain text ────────────────────────

/** remotejobs.org's JSON-LD holds the posting as text; its page here is one paragraph. */
export const PLAIN_TEXT_POSTING = posting(
  '38001',
  'Senior Frontend Engineer, Payments',
  'Plainfield Labs',
);

/** The lines the posting reads as: a paragraph, a heading line, an intro, then a list. */
export function plainTextLines(p: Posting): string[] {
  const [lead, ...items] = description(p).split(/(?<=\.) /);
  return [lead, 'Responsibilities', 'In this role you will:', ...items.map((s) => `- ${s}`)];
}

/** remotejobs.org's spacing: a blank line between paragraphs and between items, none before a list. */
function plainTextDescription(p: Posting): string {
  const [lead, heading, intro, ...items] = plainTextLines(p);
  return [lead, heading, `${intro}\n${items.join('\n\n')}`].join('\n\n');
}

// ── A board linking a posting beside a link on BLACKLISTED_URLS ──────────────

export const LISTED_BESIDE_BLACKLISTED = posting('39001', 'Frontend Engineer, Reels', 'Clipworks');
/** The path the test puts on BLACKLISTED_URLS; nothing under it is ever served a posting. */
export const BLACKLISTED_PATH = '/pitfalls/blacklisted/social';
export const BLACKLISTED_LINK = `${BLACKLISTED_PATH}/39002`;
/** The wildcard entry the test puts on BLACKLISTED_URLS beside the path, as the README writes it. */
export const UPLOADS_PATTERN = '*/wp-content/uploads/*';
export const UPLOADS_LINK = '/pitfalls/blacklisted/wp-content/uploads/2026/10/39003';
/** Skipped with no BLACKLISTED_URLS entry naming it. */
export const FILE_LINK = '/pitfalls/blacklisted/files/39004-posting.pdf';
/** Requests that reached any of the three links never to be fetched, each by its path. */
export const blacklistedRequests: string[] = [];

const byId = new Map(
  [
    ...Object.values(INTERSTITIAL_POSTINGS),
    WALLED_POSTING,
    REDIRECTED_POSTING,
    REPOSTED_POSTING,
    ...CAPPED_POSTINGS,
    ...LATE_LIST_POSTINGS,
    ...STALLED_SCRIPT_POSTINGS,
    LISTED_BESIDE_BLACKLISTED,
  ].map((p) => [p.id, p]),
);

export function resetPitfalls(): void {
  challengeVisits.clear();
  stalledScript.requests = 0;
  crossSiteHosts.length = 0;
  blacklistedRequests.length = 0;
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

  // The whole page is drawn by a script started after load, as Cloudflare's Rocket Loader
  // starts whoishiring.io's, and its first request stalls the way that one did on 2026-10-15.
  app.get('/pitfalls/stalled-script/jobs', (_req, res) => {
    res
      .type('html')
      .end(
        page(
          'Open positions',
          "<div id='app'></div><script>addEventListener('load', () => " +
            "document.body.append(Object.assign(document.createElement('script'), " +
            "{ src: '/pitfalls/stalled-script/app.js' })));</script>",
        ),
      );
  });
  app.get('/pitfalls/stalled-script/app.js', async (req, res) => {
    stalledScript.requests += 1;
    if (stalledScript.requests === 1) await sleep(SCRIPT_STALL_MS);
    const items = STALLED_SCRIPT_POSTINGS.map(
      (p) =>
        `<li><a href="${origin(req)}/pitfalls/stalled-script/jobs/${p.id}">${p.title}</a></li>`,
    ).join('');
    res
      .type('js')
      .end(
        `document.getElementById('app').innerHTML = ${JSON.stringify(`<h1>Open positions</h1><ul>${items}</ul>`)};`,
      );
  });
  app.get('/pitfalls/stalled-script/jobs/:id', postingRoute);

  app.get('/pitfalls/svg-link/jobs', (req, res) => {
    const href = `${origin(req)}/pitfalls/svg-link/jobs/${SVG_LINK_POSTING.id}`;
    res.type('html').end(listPage('Open positions', [{ href, text: SVG_LINK_POSTING.title }]));
  });
  app.get(`/pitfalls/svg-link/jobs/${SVG_LINK_POSTING.id}`, (_req, res) => {
    res.type('html').end(postingPage(SVG_LINK_POSTING, SVG_LINK_ICON));
  });

  app.get('/pitfalls/plain-text/jobs', (req, res) => {
    const href = `${origin(req)}/pitfalls/plain-text/jobs/${PLAIN_TEXT_POSTING.id}`;
    res.type('html').end(listPage('Open positions', [{ href, text: PLAIN_TEXT_POSTING.title }]));
  });
  app.get(`/pitfalls/plain-text/jobs/${PLAIN_TEXT_POSTING.id}`, (_req, res) => {
    const p = PLAIN_TEXT_POSTING;
    res
      .type('html')
      .end(postingPage(p, '', jobPostingJsonLd(p, { description: plainTextDescription(p) })));
  });

  app.get('/pitfalls/cross-site/jobs', (req, res) => {
    const links = CROSS_SITE_POSTINGS.map((p) => ({ href: crossSiteHref(req, p), text: p.title }));
    res.type('html').end(listPage('Open positions across the web', links));
  });
  app.get('/pitfalls/cross-site/jobs/:id', (req, res) => {
    const at = CROSS_SITE_POSTINGS.findIndex((p) => p.id === req.params.id);
    if (at === -1) return void res.status(404).end();
    crossSiteHosts.push(req.hostname);
    const frames = at % 2 ? '<iframe></iframe>'.repeat(CROSS_SITE_FRAMES) : '';
    res.type('html').end(postingPage(CROSS_SITE_POSTINGS[at], frames));
  });

  app.get('/pitfalls/blacklisted/jobs', (req, res) => {
    const links = [
      {
        href: `${origin(req)}/pitfalls/blacklisted/jobs/${LISTED_BESIDE_BLACKLISTED.id}`,
        text: LISTED_BESIDE_BLACKLISTED.title,
      },
      { href: `${origin(req)}${BLACKLISTED_LINK}`, text: 'Watch the team reel' },
      { href: `${origin(req)}${UPLOADS_LINK}`, text: 'Our office' },
      { href: `${origin(req)}${FILE_LINK}`, text: 'Frontend Engineer, Print (PDF)' },
    ];
    res.type('html').end(listPage('Open positions', links));
  });
  app.get('/pitfalls/blacklisted/jobs/:id', postingRoute);
  // Each answers a posting, so a link fetched by mistake is also stored and shows in the jobs.
  const neverFetched: RequestHandler = (req, res) => {
    blacklistedRequests.push(req.path);
    res.type('html').end(postingPage(posting('39002', 'Frontend Engineer, Social', 'Reelhouse')));
  };
  app.get(`${BLACKLISTED_PATH}/:id`, neverFetched);
  app.get(UPLOADS_LINK, neverFetched);
  app.get(FILE_LINK, neverFetched);

  app.get(
    '/jobs',
    onHost(QUIET_BOARD_HOST, (_req, res) => {
      res
        .type('html')
        .end(page('No open positions', '<h1>No open positions</h1><p>Check back soon.</p>'));
    }),
  );
}
