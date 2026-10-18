/**
 * LinkedIn's guest search and postings. Its rate limit answers 429 and moves the page to
 * the bare homepage (measured 2026-10-14); `?bounce=1` is a search walled every time,
 * `?walls=N` one walled for its first N requests of a test. The search lives under a /linkedin.com/ path because the handler
 * matches on `linkedin.com/jobs/search?` and a *.localhost host cannot spell that.
 */

import type { Express } from 'express';
import { jobPostingJsonLd, description, onHost, page, sleep } from './html.js';
import type { Posting } from './html.js';

export const LINKEDIN_HOST = 'linkedin.localhost';

export const LINKEDIN_POSTINGS: Posting[] = [
  { id: '4400000001', title: 'Senior React Engineer, Payments', company: 'Brightwell' },
  { id: '4400000002', title: 'Frontend Engineer, Maps Platform', company: 'Cartograph' },
  { id: '4400000003', title: 'Fullstack Developer, Booking Flow', company: 'Staymore' },
];

/** Postings the fetcher looks at again for a closure, each answering as its name says. */
export const RECHECK_POSTINGS = {
  open: { id: '4400000101', title: 'React Engineer, Insights', company: 'Northbeam' },
  // The notice is written by script after load, so only a browser read sees it.
  closed: { id: '4400000102', title: 'Frontend Engineer, Ledger', company: 'Quarry Labs' },
  bounced: { id: '4400000103', title: 'UI Engineer, Search', company: 'Fernhill' },
  bounced2: { id: '4400000104', title: 'Frontend Engineer, Billing', company: 'Ashgrove' },
  bounced3: { id: '4400000105', title: 'React Developer, Onboarding', company: 'Kestrel Bay' },
} satisfies Record<string, Posting>;

const WALLED_IDS = new Set(
  [RECHECK_POSTINGS.bounced, RECHECK_POSTINGS.bounced2, RECHECK_POSTINGS.bounced3].map((p) => p.id),
);

/** When each search request came in during this test, in ms, and how many were answered at once. */
export const linkedinStats = { searchesAt: [] as number[], searching: 0, maxSearching: 0 };

export function resetLinkedin(): void {
  Object.assign(linkedinStats, { searchesAt: [], searching: 0, maxSearching: 0 });
}

/** A recheck posting's address on a fixture server listening on `port`. */
export const recheckUrl = (port: string, p: Posting): string =>
  `http://${LINKEDIN_HOST}:${port}/linkedin.com/jobs/view/${p.id}/`;

const CLOSED_NOTICE_SCRIPT =
  "<script>addEventListener('load', () => { const p = document.createElement('p');" +
  " p.textContent = 'No longer accepting applications'; document.querySelector('main').prepend(p); });</script>";

/** A guest posting page: its <main> past the 2,000 characters LinkedIn's detail wait polls for. */
const recheckPage = (p: Posting, extra = ''): string =>
  page(
    `${p.title} at ${p.company}`,
    `<main><h1>${p.title}</h1><p>${p.company}</p><p>12 applicants</p>` +
      `<div class="description__text">${description(p).repeat(6)}</div></main>${extra}`,
    jobPostingJsonLd(p),
  );

const searchUrl = (port: string, query: string, keywords = 'React'): string =>
  `http://${LINKEDIN_HOST}:${port}/linkedin.com/jobs/search?keywords=${keywords}&f_WT=2${query}`;

// Long enough that two searches started together are both still being answered.
const SLOW_SEARCH_MS = 2000;

/** The guest search, bounced home, on a fixture server listening on `port`. */
export const linkedinSearchUrl = (port: string): string => searchUrl(port, '&bounce=1');

/** The guest search, served with its job cards. */
export const linkedinServedSearchUrl = (port: string): string => searchUrl(port, '');

/** The guest search, walled for its first `walls` requests of a test and served after. */
export const linkedinWalledSearchUrl = (port: string, walls: number): string =>
  searchUrl(port, `&walls=${walls}`);

/** The guest search for `keywords`, answered SLOW_SEARCH_MS late so overlapping searches show. */
export const linkedinSlowSearchUrl = (port: string, keywords: string): string =>
  searchUrl(port, '&slow=1', keywords);

// The rate limit's answer as the browser gets it: 429, then a move to the homepage.
const WALL_PAGE = "<!doctype html><script>location.replace('/')</script>";

const HOMEPAGE = page(
  'LinkedIn: Log In or Sign Up',
  '<h1>Welcome to your professional community</h1>' +
    '<p>Find the right job or internship for you.</p><button>Sign in</button>',
);

const searchPage = (): string =>
  page(
    'React jobs - Remote',
    '<ul class="jobs-search__results-list">' +
      LINKEDIN_POSTINGS.map(
        (p) =>
          `<li><div class="base-card" data-entity-urn="urn:li:jobPosting:${p.id}">` +
          `<a class="base-card__full-link" href="/linkedin.com/jobs/view/${p.id}/">${p.title}</a>` +
          `<h4>${p.company}</h4></div></li>`,
      ).join('') +
      '</ul>',
  );

export function registerLinkedin(app: Express): void {
  app.get(
    '/linkedin.com/jobs/search',
    onHost(LINKEDIN_HOST, async (req, res) => {
      linkedinStats.searchesAt.push(Date.now());
      const walls = req.query.bounce ? Infinity : Number(req.query.walls ?? 0);
      if (linkedinStats.searchesAt.length <= walls) return void res.status(429).type('html').end(WALL_PAGE);
      linkedinStats.searching++;
      linkedinStats.maxSearching = Math.max(linkedinStats.maxSearching, linkedinStats.searching);
      if (req.query.slow) await sleep(SLOW_SEARCH_MS);
      linkedinStats.searching--;
      res.type('html').end(searchPage());
    }),
  );
  app.get(
    '/linkedin.com/jobs/view/:id',
    onHost(LINKEDIN_HOST, (req, res) => {
      const { open, closed } = RECHECK_POSTINGS;
      if (WALLED_IDS.has(String(req.params.id))) return void res.status(429).type('html').end(WALL_PAGE);
      if (req.params.id === open.id) return void res.type('html').end(recheckPage(open));
      if (req.params.id === closed.id) {
        return void res.type('html').end(recheckPage(closed, CLOSED_NOTICE_SCRIPT));
      }
      const p = LINKEDIN_POSTINGS.find((x) => x.id === req.params.id);
      if (!p) return void res.status(404).end();
      res
        .type('html')
        .end(
          page(
            `${p.title} at ${p.company}`,
            `<h1>${p.title}</h1><p>${p.company}</p><p>${description(p)}</p>`,
            jobPostingJsonLd(p),
          ),
        );
    }),
  );
  app.get(
    '/',
    onHost(LINKEDIN_HOST, (_req, res) => {
      res.type('html').end(HOMEPAGE);
    }),
  );
}
