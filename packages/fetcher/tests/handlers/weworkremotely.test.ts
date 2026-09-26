import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { weworkremotelyHandler, JOB_LINK_SELECTOR } from '#src/handlers/weworkremotely.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const parseLinks = (html: string) => weworkremotelyHandler.parseListPageLinks!(html);

// Every page ships these, listing or not — the two the readiness wait must ignore.
const NAV_ONLY = `
  <a href="/remote-jobs/find-your-plan?utm_source=wwr-accounts-nav-top">Post a job</a>
  <a href="/remote-jobs/post-a-remote-job">Post a remote job</a>
  <a href="/categories/remote-front-end-programming-jobs">Front-End</a>
`;

describe('weworkremotely.parseListPageLinks', () => {
  it('extracts job links from the live list fixture', () => {
    const links = parseLinks(fixture('weworkremotely-list.html'));
    expect(links.length).toBeGreaterThan(0);
    for (const url of links) {
      expect(url).toMatch(/^https:\/\/weworkremotely\.com\/remote-jobs\/[^/]+$/);
    }
  });

  it('skips the nav links that share the /remote-jobs/ namespace', () => {
    expect(parseLinks(NAV_ONLY)).toHaveLength(0);
  });

  it('deduplicates and absolutises card links', () => {
    const html = `
      <a href="/remote-jobs/acme-frontend-engineer">Acme</a>
      <a href="https://weworkremotely.com/remote-jobs/acme-frontend-engineer">Acme again</a>
      <a href="/remote-jobs/beta-corp-react-dev">Beta</a>
    `;
    expect(parseLinks(html)).toEqual([
      'https://weworkremotely.com/remote-jobs/acme-frontend-engineer',
      'https://weworkremotely.com/remote-jobs/beta-corp-react-dev',
    ]);
  });
});

describe('weworkremotely JOB_LINK_SELECTOR', () => {
  const matches = (html: string) => cheerio.load(html)(JOB_LINK_SELECTOR).length;

  // An empty category still renders the nav, so a selector that matches it
  // reports a ready listing that holds no jobs.
  it('matches nothing on a page carrying only the nav links', () => {
    expect(matches(NAV_ONLY)).toBe(0);
  });

  it('matches a real job card', () => {
    expect(matches(`${NAV_ONLY}<a href="/remote-jobs/acme-frontend-engineer">Acme</a>`)).toBe(1);
  });

  it('matches the cards in the live list fixture', () => {
    expect(matches(fixture('weworkremotely-list.html'))).toBeGreaterThan(0);
  });
});
