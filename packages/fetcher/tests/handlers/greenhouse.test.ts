import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { greenhouseHandler } from '#src/handlers/greenhouse.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');
const locFixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/locations', name), 'utf8');

const parse = (html: string) => greenhouseHandler.parseListPageLinks!(html);

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('@postingwatch/core/config', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const handlerMod = await import('#src/handlers/greenhouse.js');
  const locMod = await import('@postingwatch/core/location/location');
  return {
    handler: handlerMod.greenhouseHandler,
    locationExcluded: (loc: string | null) => locMod.placeExclusion(loc) === 'excluded',
  };
}

// job-boards.greenhouse.io company boards still serve absolute /<company>/jobs/<id>
// links, so this branch stays live even though my.greenhouse.io moved to client
// routes. (The previous greenhouse-list.html fixture captured my.greenhouse.io's
// old server-rendered page, which no longer exists — replaced by this board
// capture plus the SPA fixture below.)
describe('greenhouseHandler.parseListPageLinks — company board', () => {
  it('extracts every posting from the live board fixture', () => {
    const links = parse(fixture('greenhouse-board-list.html'));
    expect(links).toContain('https://job-boards.greenhouse.io/cobalt-fjord/jobs/2478002582');
    expect(links).toContain('https://job-boards.greenhouse.io/cobalt-fjord/jobs/3387698276');
    expect(links).toHaveLength(17);
  });

  it('all returned URLs contain a numeric job ID (path or gh_jid param)', () => {
    const links = parse(fixture('greenhouse-board-list.html'));
    expect(links.length).toBeGreaterThan(0);
    for (const url of links) {
      const u = new URL(url);
      const hasPathId = /\/jobs\/\d+/.test(u.pathname);
      const hasGhJid = /^\d+$/.test(u.searchParams.get('gh_jid') ?? '');
      expect(hasPathId || hasGhJid, `Not a job URL: ${url}`).toBe(true);
    }
  });

  it('rejects the board nav and policy links', () => {
    const links = parse(fixture('greenhouse-board-list.html'));
    expect(links.some((u) => u.includes('privacy-policy'))).toBe(false);
  });
});

describe('greenhouseHandler.parseListPageLinks', () => {
  it('deduplicates identical URLs', () => {
    const html = `
      <a href="https://job-boards.greenhouse.io/acme/jobs/123456">Job A</a>
      <a href="https://job-boards.greenhouse.io/acme/jobs/123456">Job A (dup)</a>
      <a href="https://job-boards.greenhouse.io/acme/jobs/789012">Job B</a>
    `;
    const links = parse(html);
    expect(links).toHaveLength(2);
    expect(links[0]).toBe('https://job-boards.greenhouse.io/acme/jobs/123456');
    expect(links[1]).toBe('https://job-boards.greenhouse.io/acme/jobs/789012');
  });

  // No configured site currently produces these — my.greenhouse.io used to link
  // straight out to customer ATS domains and now routes everything through its
  // own SPA. Kept because a greenhouse.io-hosted embed can still carry gh_jid.
  it('matches gh_jid query-param pattern (custom ATS embedding Greenhouse)', () => {
    const html = `<a href="https://careers.example.com/position?gh_jid=9876543">Role</a>`;
    const links = parse(html);
    expect(links).toHaveLength(1);
    expect(links[0]).toBe('https://careers.example.com/position?gh_jid=9876543');
  });

  it('ignores nav links without job IDs', () => {
    const html = `
      <a href="/departments/engineering">Engineering Dept</a>
      <a href="/jobs">All Jobs</a>
      <a href="/">Home</a>
    `;
    expect(parse(html)).toHaveLength(0);
  });
});

// Regression: my.greenhouse.io switched its result cards from absolute
// job-boards.greenhouse.io links to client-side routes /jobs/<company>/<id>.
// The old /\/jobs\/\d+/ test needs a digit straight after /jobs/, so every card
// was rejected and the site silently returned 0 jobs on every run for weeks.
describe('greenhouseHandler.parseListPageLinks — my.greenhouse.io SPA routes', () => {
  it('finds every job card in the live SPA fixture', () => {
    const links = parse(fixture('greenhouse-list-spa.html'));
    expect(links).toHaveLength(12);
  });

  it('rewrites SPA routes to canonical public board URLs', () => {
    const links = parse(fixture('greenhouse-list-spa.html'));
    expect(links).toContain('https://job-boards.greenhouse.io/cobalt-fjord/jobs/2423421076');
    expect(links).toContain('https://job-boards.greenhouse.io/sentinellabs/jobs/7799926109');
    // my.greenhouse.io detail pages are a session-gated SPA with no description
    // markup, so nothing may point back at that host.
    for (const url of links) expect(new URL(url).hostname).toBe('job-boards.greenhouse.io');
  });

  it('drops the filter query when rewriting', () => {
    const html = `<a href="/jobs/acme/123456?query=react&date_posted=past_five_days">Role</a>`;
    expect(parse(html)).toEqual(['https://job-boards.greenhouse.io/acme/jobs/123456']);
  });

  it('rewrites absolute my.greenhouse.io links too', () => {
    const html = `<a href="https://my.greenhouse.io/jobs/acme/123456">Role</a>`;
    expect(parse(html)).toEqual(['https://job-boards.greenhouse.io/acme/jobs/123456']);
  });

  it('does not mistake nav or non-job routes for job cards', () => {
    const html = `
      <a href="/jobs">Jobs</a>
      <a href="/jobs/acme">Company</a>
      <a href="/applications">Applications</a>
      <a href="/dashboard">Home</a>
      <a href="https://www.greenhouse.io/privacy-policy">Privacy</a>
    `;
    expect(parse(html)).toHaveLength(0);
  });

  it('collapses the two link shapes onto one URL for the same job', () => {
    const html = `
      <a href="/jobs/acme/123456">SPA card</a>
      <a href="https://job-boards.greenhouse.io/acme/jobs/123456">Canonical</a>
    `;
    expect(parse(html)).toEqual(['https://job-boards.greenhouse.io/acme/jobs/123456']);
  });
});

// These pages carry no JSON-LD, so parseDetailPageGeneric returns nothing for
// title/company — without the og:title/<title> ladder the entry would be titled
// by its raw URL and lose (company, title) cross-listing dedup entirely.
describe('greenhouseHandler.parseDetailPage — public board page', () => {
  const url = 'https://job-boards.greenhouse.io/cobalt-fjord/jobs/2423421076';
  const detail = () =>
    greenhouseHandler.parseDetailPage!(fixture('greenhouse-board-detail.html'), url);

  it('confirms the fixture really has no JSON-LD', () => {
    expect(fixture('greenhouse-board-detail.html')).not.toContain('application/ld+json');
  });

  it('reads the title from og:title, not the raw <title>', () => {
    expect(detail().title).toBe('Senior React Native Software Engineer');
  });

  it('recovers company from the "… at <Company>" page title', () => {
    // companyFromTitle() only splits on " | ", so the handler must do this
    // itself or company silently comes back undefined.
    expect(detail().company).toBe('Cobalt Fjord');
  });

  it('extracts the full description body', () => {
    const { description } = detail();
    expect(description!.length).toBeGreaterThan(1000);
    expect(description).toContain('About Cobalt Fjord');
  });

  it('never uses og:description (it holds the location, not prose)', () => {
    expect(detail().description).not.toBe('Remote');
  });

  it('falls back to the URL slug when the title is not the expected shape', () => {
    const html =
      '<title>Careers</title><div class="job__description">' + 'x'.repeat(200) + '</div>';
    expect(greenhouseHandler.parseDetailPage!(html, url).company).toBe('cobalt-fjord');
  });
});

describe('greenhouseHandler.parseLocation', () => {
  const p = (html: string) => greenhouseHandler.parseLocation!(html);

  it('reads single-location pages from .job__location', () => {
    expect(p(locFixture('greenhouse-detail-1.html'))).toBe('Remote');
    expect(p(locFixture('greenhouse-detail-2.html'))).toBe('New York');
  });

  it('captures comma-separated multi-location strings', () => {
    const out = p(locFixture('greenhouse-detail-3.html'))!;
    expect(out).toContain('Buenos Aires');
    expect(out).toContain('Lima');
  });

  it('returns null when there is no .job__location node', () => {
    expect(p('<div></div>')).toBeNull();
  });
});

describe('greenhouseHandler location filtering', () => {
  it('excludes a multi-city entry when ANY listed city matches a needle', async () => {
    const { handler, locationExcluded } = await withExcluded(['lima']);
    const loc = handler.parseLocation!(locFixture('greenhouse-detail-3.html'));
    expect(locationExcluded(loc)).toBe(true);
  });

  it('keeps a "Remote" entry when excluding india', async () => {
    const { handler, locationExcluded } = await withExcluded(['india']);
    const loc = handler.parseLocation!(locFixture('greenhouse-detail-1.html'));
    expect(locationExcluded(loc)).toBe(false);
  });
});

// No work-type field on Greenhouse: employers type it into the location.
describe('greenhouseHandler.parseWorkTypes (words in the location)', () => {
  const location = (text: string) => `<div class="job__location"><div>${text}</div></div>`;

  it.each([
    ['Remote', ['remote']],
    ['Remote - US', ['remote']],
    ['Hybrid - New York', ['hybrid']],
    ['San Francisco, Palo Alto, Los Angeles, Toronto', []],
    ['New York (Hybrid) or Remote', []],
    ['Anywhere', ['remote']],
    ['Anywhere; Europe', ['remote']],
    ['Hybrid, anywhere in Germany', []],
  ])('reads %j as %j', (text, workTypes) => {
    expect(greenhouseHandler.parseWorkTypes!(location(text))).toEqual(workTypes);
  });
});
