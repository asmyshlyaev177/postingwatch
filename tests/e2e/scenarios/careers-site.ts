/**
 * A company careers site no board handler knows, shaped like cplusoft.com's on 2026-10-24: a
 * banner <h1> above the posting, a JSON-LD JobPosting holding one paragraph and an email for the
 * company, and the arrangement and city only in the visible posting block.
 */

import type { Express } from 'express';
import { jobPostingJsonLd, onHost, origin, page } from './html.js';
import type { Posting } from './html.js';

export const CAREERS_HOST = 'cplusoft-like.localhost';

export const CAREERS_POSTING: Posting = {
  id: 'full-stack-software-engineer-mern-3',
  title: 'Full Stack Software Engineer (MERN)',
  company: 'Cplusoft',
};

export const CAREERS_BANNER = 'Infinite Possibilities. One Team';
export const CAREERS_JSON_LD_COMPANY = 'admin@gmail.com';

/** What the JSON-LD says: the role, and nothing about where or how it is worked. */
export const ABOUT_THE_ROLE =
  'About the Role. We are looking for a Full Stack Software Engineer with strong experience in the ' +
  'MERN stack to design, build and maintain web applications for our clients. You will work across ' +
  'the whole product, from React interfaces to Node.js services and MongoDB data models, and take ' +
  'features from an idea to production with a small team of engineers and designers.';

// The visible posting block, a line per element. Its own text: html.ts's description() says
// "fully remote", which would contradict the on-site label the gates must read here.
const CAREERS_POSTING_LINES = [
  CAREERS_POSTING.title,
  'Full Time (On Site)',
  'Doha, Qatar',
  'Our delivery office in Doha builds booking, logistics and payments platforms for clients ' +
    'across the Gulf. As a Full Stack Software Engineer you will own features end to end, pair ' +
    'with our designers on React interfaces, write Node.js and Express services over MongoDB, ' +
    'review pull requests and help plan each sprint with the product owner on site.',
  'Requirements: three years of React and Node.js, MongoDB and Express, REST API design, Git.',
];

export function registerCareersSite(app: Express): void {
  const p = CAREERS_POSTING;
  app.get(
    '/careers',
    onHost(CAREERS_HOST, (req, res) => {
      const href = `${origin(req)}/careers/${p.id}`;
      res.type('html').end(page('Careers', `<ul><li><a href="${href}">${p.title}</a></li></ul>`));
    }),
  );
  app.get(
    `/careers/${p.id}`,
    onHost(CAREERS_HOST, (_req, res) => {
      const head = jobPostingJsonLd(p, {
        title: undefined,
        jobLocationType: undefined,
        hiringOrganization: { '@type': 'Organization', name: CAREERS_JSON_LD_COMPANY },
        description: `<p>${ABOUT_THE_ROLE}</p>`,
      });
      const [title, ...rest] = CAREERS_POSTING_LINES;
      const block = `<h1>${title}</h1>${rest.map((line) => `<p>${line}</p>`).join('')}`;
      const body = `<header><h1>${CAREERS_BANNER}</h1></header><main><article>${block}</article></main>`;
      res.type('html').end(page(`${p.title} - Cplusoft`, body, head));
    }),
  );
}
