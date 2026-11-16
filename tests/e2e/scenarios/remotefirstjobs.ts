/**
 * remotefirstjobs.com as served on 2026-11-16: 13 of 14 posting pages read that day were
 * `noindex` and carried no JobPosting JSON-LD, only the site's Organization and breadcrumbs.
 * The header still shows the date, a badge per place (none on some postings) and the company card.
 */

import type { Express } from 'express';
import { description, onHost, origin, page } from './html.js';
import type { Posting } from './html.js';

export const REMOTEFIRSTJOBS_HOST = 'remotefirstjobs.com.localhost';

interface RfjPosting extends Posting {
  places: string[];
}

export const REMOTEFIRSTJOBS_POSTINGS = {
  twoPlaces: {
    id: '880101',
    title: 'Senior Frontend Engineer, Checkout',
    company: 'Umber Lantern',
    places: ['United Kingdom', 'Spain'],
  },
  onePlace: {
    id: '880102',
    title: 'Staff React Engineer, Design Systems',
    company: 'Saffron Quarry',
    places: ['Singapore'],
  },
  noPlace: {
    id: '880103',
    title: 'Frontend Developer, Billing',
    company: 'Teal Harbor',
    places: [],
  },
} satisfies Record<string, RfjPosting>;

const postings: RfjPosting[] = Object.values(REMOTEFIRSTJOBS_POSTINGS);

/** What every posting's `<time datetime>` holds. */
export const REMOTEFIRSTJOBS_POSTED = new Date(Date.now() - 86_400_000)
  .toISOString()
  .replace(/\.\d+Z$/, 'Z');

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const pathOf = (p: RfjPosting) => `/companies/${slug(p.company)}/jobs/${slug(p.title)}-${p.id}`;

const SITE_LD =
  '<script type="application/ld+json">[{"@context":"https://schema.org","@type":"Organization",' +
  '"name":"Remote First Jobs","url":"https://remotefirstjobs.com/"}]</script>';

const breadcrumbs = (p: RfjPosting): string =>
  `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: 'Remote First Jobs',
        item: 'https://remotefirstjobs.com/',
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: p.company,
        item: `https://remotefirstjobs.com/companies/${slug(p.company)}`,
      },
      {
        '@type': 'ListItem',
        position: 3,
        name: p.title,
        item: `https://remotefirstjobs.com${pathOf(p)}`,
      },
    ],
  })}</script>`;

const badge = (href: string, icon: string, label: string) =>
  `<a href="${href}" class="badge badge-soft badge-md sm:badge-lg "><span>${icon}</span> ${label}</a>`;

function detailPage(p: RfjPosting): string {
  const header =
    `<section class="content-container"><h1 class="text-4xl font-black">${p.title} </h1>` +
    `<div class="card-actions"><time class="badge badge-soft" itemprop="datePublished" datetime="${REMOTEFIRSTJOBS_POSTED}">` +
    '<span>📅</span> Yesterday</time></div><div class="mt-4 flex flex-wrap gap-2">' +
    p.places.map((place) => badge(`/jobs/locations/${slug(place)}`, '🌐', place)).join('') +
    badge('/jobs/software-development', '💻', 'Software Development') +
    badge('/jobs/senior', '🟣', 'Senior') +
    '</div></section>';
  const card =
    `<aside class="lg:sticky"><div class="p-4"><a href="/companies/${slug(p.company)}" class="jc-link">` +
    `<h2 class="text-lg font-bold line-clamp-1">${p.company}</h2></a>` +
    `<a href="/companies/${slug(p.company)}/jobs">2 open positions →</a></div></aside>`;
  const body = `<article class="prose"><h2>Job Description</h2><p>${description(p)}</p></article>`;
  const placeSuffix = p.places.length ? ` - ${p.places.join(' • ')}` : '';
  return page(
    `${p.title} at ${p.company}${placeSuffix}`,
    `<main>${header}<section>${card}${body}</section></main>`,
    `<meta name="robots" content="noindex,follow">${SITE_LD}${breadcrumbs(p)}`,
  );
}

export function registerRemotefirstjobs(app: Express): void {
  app.get(
    '/remote-jobs',
    onHost(REMOTEFIRSTJOBS_HOST, (req, res) => {
      // Absolute links: the handler resolves a relative one against the live board.
      const items = postings.map(
        (p) => `<li><a href="${origin(req)}${pathOf(p)}">${p.title}</a></li>`,
      );
      res
        .type('html')
        .end(page('Remote Jobs | Remote First Jobs', `<main><ul>${items.join('')}</ul></main>`));
    }),
  );

  app.get(
    '/companies/:company/jobs/:posting',
    onHost(REMOTEFIRSTJOBS_HOST, (req, res) => {
      const id = /-(\d+)$/.exec(String(req.params.posting))?.[1];
      const p = postings.find((x) => x.id === id);
      if (!p) return void res.status(404).end();
      res.type('html').end(detailPage(p));
    }),
  );
}
