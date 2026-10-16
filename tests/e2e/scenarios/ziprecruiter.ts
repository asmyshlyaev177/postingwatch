/**
 * ZipRecruiter Ireland as served on 2026-10-16: a server-rendered list of `/jobs/<id>-<slug>`
 * cards, and on each posting's page a JSON-LD JobPosting beside a list of other postings. One
 * feed can file a job title before the employer ("<title> @ <Company>"), most often another
 * posting's: 29 of the 96 postings on five list pages read that day named their employer so.
 */

import type { Express } from 'express';
import { description, onHost, page } from './html.js';
import type { Posting } from './html.js';

export const ZIPRECRUITER_HOST = 'ziprecruiter.ie.localhost';

type Address = Record<
  'addressLocality' | 'addressRegion' | 'postalCode' | 'addressCountry',
  string
>;

interface ZipPosting extends Posting {
  /** The employer as the board files it; `company` is the one a reader should see. */
  employer: string;
  address: Address;
  /** The place line the card and the header show, which the JSON-LD spells out. */
  placeLine: string;
}

export const ZIPRECRUITER_POSTINGS = {
  inCity: {
    id: '700100201',
    title: 'Frontend Engineer, Design Systems',
    company: 'Saffron Summit',
    employer: 'Saffron Summit',
    address: {
      addressLocality: 'Waterford',
      addressRegion: 'Munster',
      postalCode: 'X91',
      addressCountry: 'Ireland',
    },
    placeLine: 'Waterford,Muns,IE,X91 V62N',
  },
  feedNamed: {
    id: '700100202',
    title: 'Senior Backend Engineer (Go)',
    company: 'Umber Vista',
    employer: 'Senior Frontend Engineer (React) @ Umber Vista',
    address: { addressLocality: '', addressRegion: '', postalCode: '', addressCountry: 'Ireland' },
    placeLine: 'Ireland',
  },
} satisfies Record<string, ZipPosting>;

/** Linked from every posting's Similar Jobs list and never from the search. */
export const ZIPRECRUITER_SIDEBAR_POSTING: Posting = {
  id: '700100299',
  title: 'Angular Developer, Trading Screens',
  company: 'Topaz Tundra',
};

const postings: ZipPosting[] = Object.values(ZIPRECRUITER_POSTINGS);

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const pathOf = (p: Posting & { employer?: string }) =>
  `/jobs/${p.id}-${slug(p.title)}-at-${slug(p.employer ?? p.company)}`;

const card = (p: Posting & { employer?: string; placeLine?: string }) =>
  '<li class="job-listing"><div class="jobList-introWrap"><div class="jobList-intro">' +
  `<a class="jobList-title job-link" href="${pathOf(p)}"><strong>${p.title}</strong></a>` +
  '<ul class="jobList-introMeta">' +
  `<li><i class="text-muted fas fa-building"></i>${p.employer ?? p.company}</li>` +
  `<li><i class="text-muted fas fa-map-marker-alt"></i>${p.placeLine ?? 'Dublin, Dublin, Ireland'}</li>` +
  '</ul></div></div><div class="jobList-date text-muted u-textNoWrap">16 Oct</div></li>';

const CHROME =
  '<nav><a href="/employers/sign_in">Employers Log In</a> <a href="/profiles/sign_up">Create Free Account</a> ' +
  '<a href="/jobs.rss">Jobs feed</a></nav>';

function listPage(): string {
  const facet = `<h5 class="facet-workplace">Workplace</h5><ul class="results-options results-options-remote"><li><a class="results-action" href="/jobs/search?q=frontend&amp;remote=on_site&amp;sort=published_at">On Site (${postings.length})</a></li></ul>`;
  const pagination =
    '<div class="jobs-pagination text-center"><ul class="pagination"><li class="active"><a href="#">1</a></li>' +
    '<li><a rel="next" href="/jobs/search?q=frontend&amp;page=2&amp;sort=published_at">2</a></li></ul></div>';
  return page(
    'Frontend Jobs in Ireland | ZipRecruiter Ireland',
    `${CHROME}${facet}<h1>Frontend Jobs in Ireland</h1><ul class="jobList">${postings.map(card).join('')}</ul>${pagination}`,
  );
}

// The board's own shape: a date with no time, no jobLocationType, and the script in <body>.
function jsonLd(p: ZipPosting): string {
  const data = {
    '@context': 'http://schema.org/',
    '@type': 'JobPosting',
    title: p.title,
    datePosted: new Date().toISOString().slice(0, 10),
    validThrough: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    description: `<p>${description(p)}</p>`,
    directApply: false,
    hiringOrganization: { '@type': 'Organization', name: p.employer, url: '', sameAs: '' },
    jobLocation: {
      '@type': 'Place',
      geo: { '@type': 'GeoCoordinates', longitude: -8.0, latitude: 53.0 },
      address: { '@type': 'PostalAddress', ...p.address },
    },
    employmentType: 'Full Time',
  };
  return `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
}

function detailPage(p: ZipPosting): string {
  const header =
    '<div class="text-muted"><span>Posted 16 October, 2026</span></div>' +
    '<div class="jobDetail-header"><div class="jobDetail-headerIntro">' +
    `<h1 class="u-mv--remove u-textH2">${p.title}</h1><div class="u-mt--large">` +
    `<div class="text-primary text-large"><strong>${p.employer}</strong></div>` +
    `<div><span><i class="fas fa-map-marker-alt"></i><span class="u-ml--xsmall">${p.placeLine}</span></span>` +
    '<span class="u-ml--xsmall text-muted"><i class="fas fa-hourglass"></i><span class="u-ml--xsmall">Full Time</span></span></div>' +
    `<div class="job-posting-reference"><span class="job-posting-reference-label">Reference:</span> 490_700100_${p.id}</div>` +
    '</div></div></div><hr>';
  const body = `<div class="job-body"><p>${description(p)}</p></div>`;
  const similar = `<h3>Similar Jobs</h3><ul class="jobList">${card(ZIPRECRUITER_SIDEBAR_POSTING)}</ul>`;
  return page(
    `${p.title} Job at ${p.employer} in Ireland | ZipRecruiter Ireland`,
    `${CHROME}${header}${body}${jsonLd(p)}${similar}`,
  );
}

const MISSING =
  "<p>We're sorry, this job does not exist. In the meantime, check out some of our latest Job postings:</p>";

export function registerZiprecruiter(app: Express): void {
  app.get(
    '/jobs/search',
    onHost(ZIPRECRUITER_HOST, (_req, res) => {
      res.type('html').end(listPage());
    }),
  );

  app.get(
    '/jobs/:posting',
    onHost(ZIPRECRUITER_HOST, (req, res) => {
      const id = /^\d+/.exec(String(req.params.posting))?.[0];
      const p = postings.find((x) => x.id === id);
      if (!p) return void res.status(404).type('html').end(page('ZipRecruiter Ireland', MISSING));
      res.type('html').end(detailPage(p));
    }),
  );
}
