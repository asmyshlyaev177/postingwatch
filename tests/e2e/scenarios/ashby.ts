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
  /** A state or province, between the city and the country. */
  region?: string;
  country: string;
  locationType: 'On-site' | 'Hybrid' | 'Remote';
  /** A sentence of the employer's own ahead of the description. */
  lead?: string;
}

const posting = (
  id: string,
  title: string,
  city: string,
  country: string,
  locationType: AshbyPosting['locationType'],
  region?: string,
): AshbyPosting => ({
  id,
  title,
  company: 'Kestrel Robotics',
  city,
  region,
  country,
  locationType,
});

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
  /** The US state: an allowed "georgia" matched it as text (review, 2026-10-03). */
  onSiteUsGeorgia: posting(
    '7b41c0d2-93e5-4a8f-b6c1-0e2d5f9ae2e5',
    'Frontend Engineer, Depot Scheduling',
    'Atlanta',
    'United States',
    'On-site',
    'Georgia',
  ),
  /** Remote in a country EXCLUDED_LOCATIONS names, while the text says the team hires anywhere. */
  remoteIndiaAnywhere: {
    ...posting(
      'f7c2d4e8-1a39-4b5f-8d6a-3c9e0b2fe2e8',
      'Senior React Engineer, Mission Planning',
      'Bengaluru',
      'India',
      'Remote',
      'Karnataka',
    ),
    lead: 'We are a globally distributed team, and you can work from anywhere in the world.',
  },
  /** The same claim from a country neither allowed nor excluded: the model reads where it hires. */
  remoteCanadaAnywhere: {
    ...posting(
      'b3e7f1a4-5d26-4c8b-9a1e-7f2d4c6be2ea',
      'Frontend Engineer, Telemetry Dashboards',
      'Toronto',
      'Canada',
      'Remote',
      'Ontario',
    ),
    lead: 'We are a globally distributed team, and you can work from anywhere in the world.',
  },
  /** Remote in that country, with nothing in the text about anywhere else. */
  remoteCanada: posting(
    'c8a2d5f3-9e41-4b7c-8d3a-2e6f1b9ce2eb',
    'Frontend Engineer, Fleet Maintenance',
    'Vancouver',
    'Canada',
    'Remote',
    'British Columbia',
  ),
  /** Tbilisi as Ashby's JSON-LD geocodes it, the country Georgia as the US (2026-09-28). */
  onSiteHomeUsCoded: posting(
    'c3e8a5f1-2d74-4b96-8e0a-51f7d6b2e2e6',
    'React Engineer, Route Optimisation',
    'Tbilisi',
    'United States',
    'On-site',
    'Georgia',
  ),
};

const section = (heading: string, value: string): string =>
  `<div class="_section_f7cvd_36"><h2 class="_heading_f7cvd_52">${heading}</h2><p>${value}</p></div>`;

export const ashbyLeftPane = (p: AshbyPosting): string =>
  '<div class="_left_5yu8i_421 ashby-job-posting-left-pane">' +
  section('Location', [p.city, p.region, p.country].filter(Boolean).join(', ')) +
  section('Employment Type', 'Full time') +
  section('Location Type', p.locationType) +
  section('Department', 'Engineering') +
  '</div>';

export function ashbyPostingPage(p: AshbyPosting): string {
  const text = [p.lead, description(p)].filter(Boolean).join(' ');
  const head = jobPostingJsonLd(p, {
    description: `<p>${text}</p>`,
    jobLocation: {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        addressLocality: p.city,
        addressRegion: p.region,
        addressCountry: p.country,
      },
    },
    jobLocationType: p.locationType === 'On-site' ? undefined : 'TELECOMMUTE',
  });
  return page(
    `${p.title} @ ${p.company}`,
    `<h1 class="ashby-job-posting-heading">${p.title}</h1>` +
      `<div class="_details_5yu8i_417">${ashbyLeftPane(p)}` +
      `<div class="ashby-job-posting-right-pane"><p>${text}</p></div></div>`,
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
