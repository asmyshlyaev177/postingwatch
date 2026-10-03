/**
 * An Ashby posting as its React app renders it (checked 2026-10-03). The arrangement
 * is stated only in the left pane's "Location Type" row: the JSON-LD leaves an
 * on-site posting unmarked and marks a hybrid one TELECOMMUTE, like a remote one.
 * The postings are listed from a page of the fixture's own, the way a Google result
 * or an aggregator links them.
 */

import type { Express } from 'express';
import { description, jobPostingJsonLd, onHost, origin, page } from './html.js';
import type { Posting } from './html.js';

export const ASHBY_HOST = 'jobs.ashbyhq.com.localhost';

const BOARD = 'kestrel';

export interface AshbyPosting extends Posting {
  city: string;
  country: string;
  locationType: 'On-site' | 'Hybrid' | 'Remote';
}

const posting = (
  id: string,
  title: string,
  city: string,
  country: string,
  locationType: AshbyPosting['locationType'],
): AshbyPosting => ({ id, title, company: 'Kestrel Robotics', city, country, locationType });

export const ASHBY_POSTINGS = {
  /** The shape that passed on 2026-10-03: on-site, in a city the place rules leave out. */
  onSiteAway: posting(
    'd0b90189-0113-43e4-8001-9daa34b5e2e1',
    'Software Engineer, Command Centre',
    'Zürich',
    'Switzerland',
    'On-site',
  ),
  onSiteHome: posting(
    '5f1c2a77-2041-4c6e-9b3d-7e8a1c0de2e2',
    'Frontend Engineer, Operator Maps',
    'Tbilisi',
    'Georgia',
    'On-site',
  ),
  /** Passed the same way on 2026-09-26, its JSON-LD reading TELECOMMUTE. */
  hybridAway: posting(
    '2c7d9e41-8f63-4b05-b1a2-6d4e0f3ae2e4',
    'Product Engineer, Alert Triage',
    'Dublin',
    'Ireland',
    'Hybrid',
  ),
  remote: posting(
    '9a3e6b10-5528-4d71-a0f4-3b2c9d1fe2e3',
    'Senior Frontend Engineer, Fleet Console',
    'Berlin',
    'Germany',
    'Remote',
  ),
};

const section = (heading: string, value: string): string =>
  `<div class="_section_f7cvd_36"><h2 class="_heading_f7cvd_52">${heading}</h2><p>${value}</p></div>`;

export const ashbyLeftPane = (p: AshbyPosting): string =>
  '<div class="_left_5yu8i_421 ashby-job-posting-left-pane">' +
  section('Location', `${p.city}, ${p.country}`) +
  section('Employment Type', 'Full time') +
  section('Location Type', p.locationType) +
  section('Department', 'Engineering') +
  '</div>';

export function ashbyPostingPage(p: AshbyPosting): string {
  const head = jobPostingJsonLd(p, {
    jobLocation: {
      '@type': 'Place',
      address: { '@type': 'PostalAddress', addressLocality: p.city, addressCountry: p.country },
    },
    jobLocationType: p.locationType === 'On-site' ? undefined : 'TELECOMMUTE',
  });
  return page(
    `${p.title} @ ${p.company}`,
    `<h1 class="ashby-job-posting-heading">${p.title}</h1>` +
      `<div class="_details_5yu8i_417">${ashbyLeftPane(p)}` +
      `<div class="ashby-job-posting-right-pane"><p>${description(p)}</p></div></div>`,
    head,
  );
}

export function registerAshby(app: Express): void {
  app.get('/ashby/jobs', (req, res) => {
    const items = Object.values(ASHBY_POSTINGS).map((p) => {
      const url = new URL(`/${BOARD}/${p.id}`, origin(req));
      url.hostname = ASHBY_HOST;
      return `<li><a href="${url.href}">${p.title}</a></li>`;
    });
    res.type('html').end(page('Kestrel Robotics jobs', `<ul>${items.join('')}</ul>`));
  });

  app.get(
    `/${BOARD}/:id`,
    onHost(ASHBY_HOST, (req, res) => {
      const p = Object.values(ASHBY_POSTINGS).find((x) => x.id === req.params.id);
      if (!p) return void res.status(404).end();
      res.type('html').end(ashbyPostingPage(p));
    }),
  );
}
