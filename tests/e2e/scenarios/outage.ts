/**
 * Postings behind a temporary outage, on a board the generic handler reads. While the
 * outage is on, each posting fails the way one did during Greenhouse's outages
 * (2026-09-21, 09-30); once it lifts, each serves the posting.
 */

import type { Express } from 'express';
import { description, jobPostingJsonLd, origin, page } from './html.js';
import type { Posting } from './html.js';

export const OUTAGE_POSTINGS = {
  /** Greenhouse's own outage page, answered 503. */
  unavailable: { id: '38001', title: 'Frontend Engineer, Payments', company: 'Brightmoor' },
  /** The connection closed with nothing sent, so the browser shows its own error page. */
  dropped: { id: '38002', title: 'Senior Frontend Engineer, Growth', company: 'Coldharbour' },
  /** No answer at all, as two Greenhouse postings gave during the 09-30 outage. */
  silent: { id: '38003', title: 'Frontend Engineer, Data Tools', company: 'Westerly Mill' },
} satisfies Record<string, Posting>;

/** On a host no resolver knows, so the browser shows its DNS error page on every fetch. */
export const UNRESOLVABLE_POSTING: Posting = {
  id: '38004',
  title: 'Frontend Engineer, Field Maps',
  company: 'Nowhere Atlas',
};

/** Whether the outage is on, and how many times each posting met it. */
export const outage = { on: false, hits: new Map<string, number>() };

export function resetOutage(): void {
  outage.on = false;
  outage.hits.clear();
}

const OUTAGE_PAGE = page(
  'Error',
  "<h1>Error</h1><p>503</p><p>Service Unavailable</p><p>We're a little lost in the weeds right now.</p>" +
    '<p>Try refreshing your browser or come back a little later.</p>',
);

export function registerOutage(app: Express): void {
  app.get('/outage/jobs', (req, res) => {
    const { id, title } = UNRESOLVABLE_POSTING;
    const links = [
      ...Object.values(OUTAGE_POSTINGS).map((p) => [`${origin(req)}/outage/jobs/${p.id}`, p.title]),
      [`http://postingwatch-e2e-${id}.invalid/outage/jobs/${id}`, title],
    ];
    const items = links.map(([href, text]) => `<li><a href="${href}">${text}</a></li>`).join('');
    res.type('html').end(page('Open positions', `<h1>Open positions</h1><ul>${items}</ul>`));
  });

  app.get('/outage/jobs/:id', (req, res) => {
    const p = Object.values(OUTAGE_POSTINGS).find((x) => x.id === req.params.id);
    if (!p) return void res.status(404).end();
    if (!outage.on) {
      const body = `<article><h1>${p.title}</h1><p>${p.company}</p><p>${description(p)}</p></article>`;
      return void res
        .type('html')
        .end(page(`${p.title} at ${p.company}`, body, jobPostingJsonLd(p)));
    }
    outage.hits.set(p.id, (outage.hits.get(p.id) ?? 0) + 1);
    if (p === OUTAGE_POSTINGS.unavailable)
      return void res.status(503).type('html').end(OUTAGE_PAGE);
    if (p === OUTAGE_POSTINGS.dropped) return void req.socket.destroy();
    // silent: the request is held until the browser gives up on it.
  });
}
