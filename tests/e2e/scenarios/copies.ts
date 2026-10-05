/**
 * One posting reached from two places, as on 2026-10-05: the extension sent it on site in
 * Dubai, then the fetcher read the same text from LinkedIn's guest page, which shows no
 * workplace type and names the city in the page's language. Served on a plain path, so the
 * generic handler reads it, and that handler parses no work type either.
 */

import type { Express } from 'express';
import { description, jobPostingJsonLd, origin, page } from './html.js';
import type { Posting } from './html.js';

export const COPIED_POSTING: Posting = {
  id: '36001',
  title: 'Front-End React Engineer, Dispatch Console',
  company: 'Sandpiper Freight',
};

/** Where the board's copy places it: Dubai, written in Arabic. */
export const COPIED_POSTING_CITY = 'دبي';

export function registerCopies(app: Express): void {
  const p = COPIED_POSTING;
  app.get('/copies/jobs', (req, res) => {
    const href = `${origin(req)}/copies/jobs/${p.id}`;
    res.type('html').end(page('Copies', `<ul><li><a href="${href}">${p.title}</a></li></ul>`));
  });
  app.get(`/copies/jobs/${p.id}`, (_req, res) => {
    const head = jobPostingJsonLd(p, {
      jobLocationType: undefined,
      jobLocation: {
        '@type': 'Place',
        address: { '@type': 'PostalAddress', addressLocality: COPIED_POSTING_CITY },
      },
    });
    const body = `<article><h1>${p.title}</h1><p>${p.company}</p><p>${description(p)}</p></article>`;
    res.type('html').end(page(`${p.title} at ${p.company}`, body, head));
  });
}
