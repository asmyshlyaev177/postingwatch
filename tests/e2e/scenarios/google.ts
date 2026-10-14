/**
 * Google's search page and its /sorry wall, served at the address the sweep is
 * pointed at through GOOGLE_SEARCH_URL. A search profile's first query lands on
 * the wall, as a fresh or rotated profile's did on most runs. In `lifts` mode the
 * wall clears itself a few seconds later, the way a solver click's did (logs,
 * 2026-09-21/22); in `holds` mode it never clears.
 */

import type { Express, Request } from 'express';
import { description, jobPostingJsonLd, origin, page } from './html.js';
import type { Posting } from './html.js';

export type WallMode = 'lifts' | 'holds';

/** After the fetcher's 2 s idle wait, so the wall is still up when it looks. */
export const WALL_LIFT_MS = 5000;

const PASSED_COOKIE = 'e2e_search_ok=1';

export const GOOGLE_RESULTS: Posting[] = [
  { id: '20001', title: 'Frontend Engineer, Growth', company: 'Orbital Data' },
  { id: '20002', title: 'Senior Fullstack Engineer, Maps', company: 'Fieldnote' },
];

/** The first result's apply form, listed beside it as Google lists Workday's and Lever's. */
export const GOOGLE_APPLY_FORM = `/google-results/jobs/${GOOGLE_RESULTS[0].id}/apply`;

/** A result that is a list of postings, as jobvector.de's search pages were (2026-10-09). */
export const GOOGLE_LIST_PAGE = '/google-results/jobs/frontend/';
export const GOOGLE_LIST_POSTINGS: Posting[] = [
  { id: '20003', title: 'Frontend Engineer, Checkout', company: 'Larkhill' },
  { id: '20004', title: 'React Developer, Platform', company: 'Quillmark Labs' },
  { id: '20005', title: 'UI Engineer, Design Systems', company: 'Tidewren' },
];

/** What the wall saw: one hit per browser launch, its pass being a session cookie. */
export const googleStats = { walls: 0 };

export function resetGoogleScenario(): void {
  googleStats.walls = 0;
}

/** GOOGLE_SEARCH_URL for a fixture server at `base`. */
export const googleSearchUrl = (base: string, mode: WallMode): string =>
  `${base}/google/${mode}/search`;

/** The site entry: any URL naming google.com/search resolves to the sweep. */
export const googleSiteUrl = (base: string): string => `${base}/google.com/search?q=postingwatch`;

function serp(req: Request): string {
  const q = String(req.query.q ?? '');
  // Results for the first board's first page only; every other query is empty.
  const hits = q.includes('site:lever.co') && !req.query.start ? GOOGLE_RESULTS : [];
  const items = hits
    .map(
      (p) =>
        `<div class="g"><a href="${origin(req)}/google-results/jobs/${p.id}"><h3>${p.title} - ${p.company}</h3></a></div>`,
    )
    .join('');
  const form =
    hits.length > 0
      ? `<div class="g"><a href="${origin(req)}${GOOGLE_APPLY_FORM}"><h3>Apply - ${hits[0].title}</h3></a></div>`
      : '';
  const list =
    hits.length > 0
      ? `<div class="g"><a href="${origin(req)}${GOOGLE_LIST_PAGE}"><h3>${GOOGLE_LIST_POSTINGS.length} Frontend Jobs</h3></a></div>`
      : '';
  const body = items + form + list || '<p>Your search did not match any documents.</p>';
  return page(`${q} - Google Search`, `<div id="search"><div id="rso">${body}</div></div>`);
}

function sorryPage(mode: WallMode, continueUrl: string): string {
  const lift =
    mode === 'lifts'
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

export function registerGoogle(app: Express): void {
  app.get('/google/:mode/search', (req, res) => {
    if (!(req.headers.cookie ?? '').includes(PASSED_COOKIE)) {
      googleStats.walls++;
      const back = `${origin(req)}${req.originalUrl}`;
      return void res.redirect(
        302,
        `/google/${req.params.mode}/sorry/index?continue=${encodeURIComponent(back)}`,
      );
    }
    res.type('html').end(serp(req));
  });

  app.get('/google/:mode/sorry/index', (req, res) => {
    const mode: WallMode = req.params.mode === 'holds' ? 'holds' : 'lifts';
    res.type('html').end(sorryPage(mode, String(req.query.continue ?? '/')));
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
