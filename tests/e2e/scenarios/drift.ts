/**
 * An Ashby board that ships a redesign between fetches: the JSON-LD its handler reads
 * company and date from is gone, while every page still loads and reads well. Each
 * fetch lists postings no earlier fetch listed, as a live board's newest do.
 */

import type { Express } from 'express';
import { ASHBY_HOST, ashbyLeftPane, ashbyPostingPage } from './ashby.js';
import type { AshbyPosting } from './ashby.js';
import { description, onHost, origin, page } from './html.js';

const BOARD = 'osprey';
const TITLES = [
  'Frontend Engineer, Flight Planner',
  'Senior React Engineer, Ground Station',
  'Product Engineer, Telemetry Views',
  'Design Systems Engineer, Mission Control',
];

/** The postings a fetch lists: a batch of its own, so the API never answers them as seen. */
export function driftPostings(batch: number): AshbyPosting[] {
  return TITLES.map((title, i) => ({
    id: `0d5e${batch}a1${i}-4c2b-4f6e-9a3d-7b1c2e${batch}f${i}a9d0`,
    title,
    company: 'Osprey Labs',
    city: 'Lisbon',
    country: 'Portugal',
    locationType: 'Remote',
  }));
}

let batch = 0;
let isRedesigned = false;

export function resetDriftScenario(): void {
  batch = 0;
  isRedesigned = false;
}

/** What the next fetch finds: batch `n`, in the markup before or after the redesign. */
export function showDriftBatch(n: number, redesigned: boolean): void {
  batch = n;
  isRedesigned = redesigned;
}

// The redesign: rendered into new containers with no JSON-LD; the left pane survives it.
const redesignedPage = (p: AshbyPosting): string =>
  page(
    `${p.title} @ ${p.company}`,
    `<main class="posting-v2"><h1>${p.title}</h1>${ashbyLeftPane(p)}` +
      `<section><p>${description(p)}</p></section></main>`,
  );

export function registerDrift(app: Express): void {
  app.get('/drift/jobs', (req, res) => {
    const items = driftPostings(batch).map((p) => {
      const url = new URL(`/${BOARD}/${p.id}`, origin(req));
      url.hostname = ASHBY_HOST;
      return `<li><a href="${url.href}">${p.title}</a></li>`;
    });
    res.type('html').end(page('Osprey Labs jobs', `<ul>${items.join('')}</ul>`));
  });

  app.get(
    `/${BOARD}/:id`,
    onHost(ASHBY_HOST, (req, res) => {
      const p = driftPostings(batch).find((x) => x.id === req.params.id);
      if (!p) return void res.status(404).end();
      res.type('html').end(isRedesigned ? redesignedPage(p) : ashbyPostingPage(p));
    }),
  );
}
