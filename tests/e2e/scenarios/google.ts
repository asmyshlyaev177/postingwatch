/**
 * Google's search page and its /sorry wall, served at the address the sweep is
 * pointed at through GOOGLE_SEARCH_URL. A search profile's first query lands on
 * the wall, as a fresh or rotated profile's did on most runs. In `lifts` mode the
 * wall clears itself a few seconds later, the way a solver click's did (logs,
 * 2026-09-21/22); in `holds` mode it never clears. `holds-first` and `soft` play
 * a bad profile: the first browser launch meets a wall that never lifts, or
 * Google's no-results answer to every query (2026-10-23), until another launch
 * has visited.
 */

import type { Express, Request, Response } from 'express';
import { description, jobPostingJsonLd, origin, page } from './html.js';
import type { Posting } from './html.js';

export type GoogleMode = 'lifts' | 'holds' | 'holds-first' | 'soft';

/** After the fetcher's 2 s idle wait, so the wall is still up when it looks. */
export const WALL_LIFT_MS = 5000;

const PASSED_COOKIE = 'e2e_search_ok=1';
// Which browser launch a request comes from: each launch is a profile of its own, with its own cookies.
const SESSION_COOKIE = 'e2e_search_session';
const FIRST_SESSION = 1;

/** lever's three pages of results, two postings each; its fourth page lists none. */
export const GOOGLE_RESULT_PAGES: Posting[][] = [
  [
    { id: '20001', title: 'Frontend Engineer, Growth', company: 'Orbital Data' },
    { id: '20002', title: 'Senior Fullstack Engineer, Maps', company: 'Fieldnote' },
  ],
  [
    { id: '20006', title: 'Frontend Developer, Billing', company: 'Copperline' },
    { id: '20007', title: 'Senior React Engineer, Search', company: 'Northvale' },
  ],
  [
    { id: '20008', title: 'Frontend Engineer, Onboarding', company: 'Saltmere' },
    { id: '20009', title: 'Fullstack Developer, Analytics', company: 'Brightloom' },
  ],
];
export const GOOGLE_RESULTS: Posting[] = GOOGLE_RESULT_PAGES.flat();

/** The first result's apply form, listed beside it as Google lists Workday's and Lever's. */
export const GOOGLE_APPLY_FORM = `/google-results/jobs/${GOOGLE_RESULTS[0].id}/apply`;

/** A result that is a list of postings, as jobvector.de's search pages were (2026-10-09). */
export const GOOGLE_LIST_PAGE = '/google-results/jobs/frontend/';
export const GOOGLE_LIST_POSTINGS: Posting[] = [
  { id: '20003', title: 'Frontend Engineer, Checkout', company: 'Larkhill' },
  { id: '20004', title: 'React Developer, Platform', company: 'Quillmark Labs' },
  { id: '20005', title: 'UI Engineer, Design Systems', company: 'Tidewren' },
];

// Every other query lists this file, which the sweep never claims: a query Google answers, so
// only the soft-block modes look like a profile Google stopped answering.
const OTHER_QUERY_RESULT = '/google-results/files/hiring-guide.pdf';

/**
 * What the search page saw: requests sent to the wall (one per launch in `lifts` mode, whose
 * pass is a cookie), browser launches, and every results page served, by its query and `start`.
 */
export const googleStats = {
  walls: 0,
  sessions: 0,
  serps: [] as Array<{ q: string; start: number }>,
  /** The user-agent of every /goto request, which shows whether the browser or Node made it. */
  gotoAgents: [] as string[],
};

export function resetGoogleScenario(): void {
  googleStats.walls = 0;
  googleStats.sessions = 0;
  googleStats.serps = [];
  googleStats.gotoAgents = [];
}

/** GOOGLE_SEARCH_URL for a fixture server at `base`. */
export const googleSearchUrl = (base: string, mode: GoogleMode): string =>
  `${base}/google/${mode}/search`;

/** The site entry: any URL naming google.com/search resolves to the sweep. */
export const googleSiteUrl = (base: string, q = 'postingwatch'): string =>
  `${base}/google.com/search?q=${encodeURIComponent(q)}`;

// Google's own wrapper: the target is readable only from the /goto redirect.
const resultItem = (href: string, title: string) =>
  `<div class="g"><a href="/goto?url=${encodeURIComponent(href)}"><h3>${title}</h3></a></div>`;

/** lever's page `index` (0-based): its postings, and on the first the apply form and the list page. */
function leverResults(req: Request, index: number): string {
  const hits = GOOGLE_RESULT_PAGES[index] ?? [];
  const items = hits.map((p) =>
    resultItem(`${origin(req)}/google-results/jobs/${p.id}`, `${p.title} - ${p.company}`),
  );
  if (index > 0 || hits.length === 0) return items.join('');
  return [
    ...items,
    resultItem(`${origin(req)}${GOOGLE_APPLY_FORM}`, `Apply - ${hits[0].title}`),
    resultItem(`${origin(req)}${GOOGLE_LIST_PAGE}`, `${GOOGLE_LIST_POSTINGS.length} Frontend Jobs`),
  ].join('');
}

/** Google's Next link sits below the results, outside `#search`, and carries the next `start`. */
function nextLink(req: Request, start: number): string {
  const next = new URL(`${origin(req)}${req.originalUrl}`);
  next.searchParams.set('start', String(start + 10));
  return `<div id="botstuff"><a id="pnnext" href="${next.pathname}${next.search}">Next</a></div>`;
}

function resultsFor(req: Request, q: string, start: number): string {
  if (q.includes('site:lever.co')) return leverResults(req, start / 10);
  return start === 0 ? resultItem(`${origin(req)}${OTHER_QUERY_RESULT}`, 'Hiring guide (PDF)') : '';
}

function serp(req: Request, isSoftBlocked: boolean): string {
  const q = String(req.query.q ?? '');
  const start = Number(req.query.start ?? 0);
  const body = isSoftBlocked ? '' : resultsFor(req, q, start);
  const isLever = q.includes('site:lever.co');
  const hasNext = !isSoftBlocked && isLever && start / 10 < GOOGLE_RESULT_PAGES.length;
  return page(
    `${q} - Google Search`,
    `<div id="search"><div id="rso">${body || '<p>Your search did not match any documents.</p>'}</div></div>` +
      (hasNext ? nextLink(req, start) : ''),
  );
}

function sorryPage(isLifting: boolean, continueUrl: string): string {
  const lift = isLifting
    ? `<script>setTimeout(() => { document.cookie = ${JSON.stringify(`${PASSED_COOKIE}; path=/`)};` +
      ` location.replace(${JSON.stringify(continueUrl)}); }, ${WALL_LIFT_MS});</script>`
    : '';
  return page(
    continueUrl,
    '<div>About this page</div><form id="captcha-form" action="index" method="post">' +
      '<p>Our systems have detected unusual traffic from your computer network. This page checks ' +
      "to see if it's really you sending the requests, and not a robot.</p>" +
      '<div id="recaptcha" class="g-recaptcha"></div></form>' +
      lift,
  );
}

/** The launch a request comes from, numbered on its first visit by a cookie that outlives a relaunch. */
function sessionOf(req: Request, res: Response): number {
  const cookie = new RegExp(`${SESSION_COOKIE}=(\\d+)`).exec(req.headers.cookie ?? '');
  if (cookie) return Number(cookie[1]);
  const session = ++googleStats.sessions;
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${session}; Path=/google; Max-Age=86400`);
  return session;
}

/** A bad first profile stays bad only until another launch visits, so a later return to it is clean. */
const isBadProfile = (session: number) =>
  session === FIRST_SESSION && googleStats.sessions === FIRST_SESSION;

const IS_WALLED: Record<GoogleMode, (session: number, hasPassed: boolean) => boolean> = {
  lifts: (_, hasPassed) => !hasPassed,
  holds: (_, hasPassed) => !hasPassed,
  'holds-first': (session) => isBadProfile(session),
  soft: () => false,
};

const MODES = Object.keys(IS_WALLED) as GoogleMode[];
const modeOf = (param: string): GoogleMode => MODES.find((mode) => mode === param) ?? 'lifts';

export function registerGoogle(app: Express): void {
  app.get('/google/:mode/search', (req, res) => {
    const mode = modeOf(req.params.mode);
    const session = sessionOf(req, res);
    if (IS_WALLED[mode](session, (req.headers.cookie ?? '').includes(PASSED_COOKIE))) {
      googleStats.walls++;
      const back = `${origin(req)}${req.originalUrl}`;
      return void res.redirect(
        302,
        `/google/${mode}/sorry/index?continue=${encodeURIComponent(back)}`,
      );
    }
    googleStats.serps.push({ q: String(req.query.q ?? ''), start: Number(req.query.start ?? 0) });
    res.type('html').end(serp(req, mode === 'soft' && isBadProfile(session)));
  });

  app.get('/goto', (req, res) => {
    googleStats.gotoAgents.push(req.headers['user-agent'] ?? '');
    res.redirect(302, String(req.query.url ?? '/'));
  });

  app.get('/google/:mode/sorry/index', (req, res) => {
    res.type('html').end(sorryPage(req.params.mode === 'lifts', String(req.query.continue ?? '/')));
  });

  // The form alone, none of the posting's text: what the keyword gate dropped such rows for.
  app.get('/google-results/jobs/:id/apply', (_req, res) => {
    res
      .type('html')
      .end(
        page(
          'Apply',
          '<form><label>Name <input name="name"></label><label>CV <input type="file"></label>' +
            '<button>Submit application</button></form>',
        ),
      );
  });

  // Before `/jobs/:id`, which would read "frontend" as an id.
  app.get(GOOGLE_LIST_PAGE, (req, res) => {
    const items = GOOGLE_LIST_POSTINGS.map(
      (p) =>
        `<li><a href="${origin(req)}/google-results/jobs/${p.id}">${p.title}</a> — ${p.company}</li>`,
    ).join('');
    res
      .type('html')
      .end(
        page(
          'Frontend Jobs',
          `<h1>${GOOGLE_LIST_POSTINGS.length} Frontend Jobs</h1><ul>${items}</ul>`,
        ),
      );
  });

  app.get('/google-results/jobs/:id', (req, res) => {
    const p = [...GOOGLE_RESULTS, ...GOOGLE_LIST_POSTINGS].find((x) => x.id === req.params.id);
    if (!p) return void res.status(404).end();
    res
      .type('html')
      .end(
        page(
          `${p.title} at ${p.company}`,
          `<article><h1>${p.title}</h1><p>${p.company}</p><p>${description(p)}</p></article>`,
          jobPostingJsonLd(p),
        ),
      );
  });
}
