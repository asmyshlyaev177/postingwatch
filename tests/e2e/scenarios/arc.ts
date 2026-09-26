/**
 * arc.dev's logged-in dashboard, as measured 2026-09-23. A detail page reads
 * "Loading...", then the nav alone, and only then the posting, while <body>
 * holds a Next.js payload the whole time. Here the posting's request starts
 * after the network has gone idle, so any gate short of the posting column
 * reads the shell. Its API answered three parallel tabs with HTTP 429 and the
 * page stayed the shell; a request overlapping another gets 429 here.
 */

import type { Express } from 'express';
import { description, onHost, origin, page, sleep } from './html.js';
import type { Posting } from './html.js';

export const ARC_HOST = 'arc.dev.localhost';

export const ARC_POSTINGS: Posting[] = [
  { id: 'pe2earc001', title: 'Senior Frontend Engineer (React)', company: 'Lumen Labs' },
  { id: 'pe2earc002', title: 'Staff Fullstack Engineer, Payments', company: 'Harbor Pay' },
  { id: 'pe2earc003', title: 'Frontend Developer, Design Systems', company: 'Northwind' },
];

// Past the fetcher's 2 s network-idle window and the 300 ms DOM quiet window.
const POSTING_REQUEST_DELAY_MS = 2600;
const POSTING_RESPONSE_DELAY_MS = 1500;

let postingRequestsInFlight = 0;

const NAV =
  '<nav><a href="/dashboard/d/full-time-jobs/browse">Full-time roles</a> ' +
  '<a href="/dashboard/d/freelance-jobs/browse">Freelance jobs</a> <a href="/dashboard/d/profile/edit">Profile</a> ' +
  '<span>Resources Global remote jobs Remote companies Resume guide Talent playbook Blog Remote dev salary explorer ' +
  'Interview Q&amp;As Arc vetting Job search status Job notifications Account Client mode Logout</span> ' +
  '<a href="/dashboard/d/global-remote-jobs/browse">Browse</a> <a href="/dashboard/d/global-remote-jobs/saved">Saved</a></nav>';

const postingHtml = (p: Posting): string =>
  `<h1>${p.title}</h1><div class="company-name">${p.company} | Remote-first software</div>` +
  '<div class="details">Location Not open to candidates in Georgia See all remote locations ' +
  'Salary Estimate N/A Seniority Senior Permanent role 2 days ago</div>' +
  `<div id="tab-job-details"><p>${description(p)}</p></div>`;

// A Next.js flight payload's worth of script text, which <body>.textContent counts.
const FLIGHT_PAYLOAD = JSON.stringify({ props: { pageProps: { chunk: 'x'.repeat(13_000) } } });

export function registerArc(app: Express): void {
  app.get(
    '/dashboard/d/global-remote-jobs/browse',
    onHost(ARC_HOST, (req, res) => {
      const cards = ARC_POSTINGS.map(
        (p) =>
          `<li><a class="job-title" href="${origin(req)}/dashboard/d/remote-jobs/${p.id}?tab=browse">` +
          `${p.title}</a> <span>${p.company}</span></li>`,
      ).join('');
      res.type('html').end(page('Global remote jobs', `${NAV}<ul>${cards}</ul>`));
    }),
  );

  app.get(
    '/dashboard/d/remote-jobs/:id',
    onHost(ARC_HOST, (req, res) => {
      const shell =
        '<div id="__next"><div aria-label="loading-view">Loading...</div></div>' +
        `<script id="__NEXT_DATA__" type="application/json">${FLIGHT_PAYLOAD}</script>` +
        `<script>
          const root = document.getElementById('__next');
          setTimeout(() => { root.innerHTML = ${JSON.stringify(NAV)}; }, 300);
          setTimeout(async () => {
            const r = await fetch('/dashboard/api/postings/${req.params.id}');
            if (r.ok) root.innerHTML = ${JSON.stringify(NAV)} + (await r.text());
          }, ${POSTING_REQUEST_DELAY_MS});
        </script>`;
      res.type('html').end(page('Hire Top Remote Software Developers', shell));
    }),
  );

  app.get(
    '/dashboard/api/postings/:id',
    onHost(ARC_HOST, async (req, res) => {
      const p = ARC_POSTINGS.find((x) => x.id === req.params.id);
      if (!p) return void res.status(404).end();
      if (postingRequestsInFlight > 0) return void res.status(429).end();
      postingRequestsInFlight++;
      try {
        await sleep(POSTING_RESPONSE_DELAY_MS);
        res.type('html').end(postingHtml(p));
      } finally {
        postingRequestsInFlight--;
      }
    }),
  );
}
