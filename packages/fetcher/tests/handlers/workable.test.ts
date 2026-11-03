import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { workableHandler, workablePostingPage } from '#src/handlers/workable.js';
import { extractDescriptionSections } from '#src/handlers/detail-page.js';
import { config } from '@postingwatch/core/config';
import { computeSimhash, hammingDistance } from '@postingwatch/core/simhash';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');
const locFixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/locations', name), 'utf8');

const parse = (html: string) => workableHandler.parseListPageLinks!(html);

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('@postingwatch/core/config', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const handlerMod = await import('#src/handlers/workable.js');
  const locMod = await import('@postingwatch/core/location/location');
  return {
    handler: handlerMod.workableHandler,
    locationExcluded: (loc: string | null) => locMod.placeExclusion(loc) === 'excluded',
  };
}

describe('workableHandler.parseListPageLinks', () => {
  it('extracts exact URLs from live fixture', () => {
    const links = parse(fixture('workable-list.html'));

    expect(links).toContain(
      'https://jobs.workable.com/view/1P8ES3QghjArKT8uTFxKXf/remote-software-engineer-(django-%2B-react-native)-in-mexico-at-ivory-orchard',
    );
    expect(links).toContain(
      'https://jobs.workable.com/view/shpLIttWNiddQS9OT0ePfH/remote-software-engineer-(django-%2B-react-native)-in-brazil-at-ivory-orchard',
    );
    expect(links).toContain(
      'https://jobs.workable.com/view/tjr4OzfSl6FACulyJoytlV/remote-software-engineer-(django-%2B-react-native)-in-uruguay-at-ivory-orchard',
    );
  });

  it('all returned URLs match the /view/<id>/<slug> pattern', () => {
    const links = parse(fixture('workable-list.html'));
    expect(links.length).toBeGreaterThan(0);
    for (const url of links) {
      expect(url).toMatch(/^https:\/\/jobs\.workable\.com\/view\/[A-Za-z0-9]{10,}\//);
    }
  });

  it('deduplicates cards that appear twice (title link + card click area)', () => {
    const html = `
      <a href="https://jobs.workable.com/view/ABC123XYZ789ab/senior-react-engineer-at-acme">Title</a>
      <a href="https://jobs.workable.com/view/ABC123XYZ789ab/senior-react-engineer-at-acme">Card</a>
      <a href="https://jobs.workable.com/view/ZZZ000WWW111qq/frontend-engineer-at-beta">Other</a>
    `;
    const links = parse(html);
    expect(links).toHaveLength(2);
    expect(links[0]).toBe(
      'https://jobs.workable.com/view/ABC123XYZ789ab/senior-react-engineer-at-acme',
    );
    expect(links[1]).toBe(
      'https://jobs.workable.com/view/ZZZ000WWW111qq/frontend-engineer-at-beta',
    );
  });

  it('ignores non-job links', () => {
    const html = `
      <a href="https://workable.com/post-a-job">Post a job</a>
      <a href="/terms">Terms</a>
      <a href="/company/abc/jobs-at-abc">Company page</a>
    `;
    expect(parse(html)).toHaveLength(0);
  });
});

describe('workableHandler.parseLocation', () => {
  const p = (html: string) => workableHandler.parseLocation!(html);

  it('reads data-ui="overview-location"', () => {
    expect(p(locFixture('workable-detail-1.html'))).toBe('Chile');
    expect(p(locFixture('workable-detail-2.html'))).toBe('Argentina');
    expect(p(locFixture('workable-detail-3.html'))).toBe('Costa Rica');
  });

  it('returns null when no overview-location cell is present', () => {
    expect(p('<div></div>')).toBeNull();
  });
});

describe('workableHandler location filtering', () => {
  it('excludes the Argentina entry when EXCLUDED_LOCATIONS=argentina', async () => {
    const { handler, locationExcluded } = await withExcluded(['argentina']);
    const loc = handler.parseLocation!(locFixture('workable-detail-2.html'));
    expect(locationExcluded(loc)).toBe(true);
  });

  it('keeps the Chile entry when excluding india', async () => {
    const { handler, locationExcluded } = await withExcluded(['india']);
    const loc = handler.parseLocation!(locFixture('workable-detail-1.html'));
    expect(locationExcluded(loc)).toBe(false);
  });
});

// One Onyx Bridge posting as served by both Workable hosts on 2026-08-11. Both
// fixtures are verbatim htmlExtractor output (src/browser.ts), so they hold
// exactly what parseDetailPage receives at scrape time — including the head
// JSON-LD the extractor prepends.
const APPLY = 'workable-apply-detail.html'; // apply.workable.com/zipdev/j/64C36DF514
const JOBS = 'workable-jobs-detail.html'; // jobs.workable.com/view/lt1n4Sp5UqHXn8w41iTThn/...

const withoutJsonLd = (html: string) =>
  html.replace(/<script type="application\/ld\+json"[\s\S]*?<\/script>/g, '');

describe('workableHandler.parseDetailPage', () => {
  const p = (html: string) => workableHandler.parseDetailPage!(html);

  it('parses title, company and date on both hosts', () => {
    expect(p(fixture(APPLY))).toMatchObject({
      title: 'Full Stack Engineer (Typescript)',
      company: 'Onyx Bridge',
      date: '2026-08-10',
    });
    expect(p(fixture(JOBS))).toMatchObject({
      title: 'Full Stack Engineer (Typescript)',
      company: 'Onyx Bridge',
      // The rendered relative date wins over JSON-LD datePosted — it tracks reposts.
      date: 'Posted today',
    });
  });

  it('recovers the company from the board DOM, minus its "at " prefix', () => {
    expect(p(withoutJsonLd(fixture(JOBS))).company).toBe('Onyx Bridge');
  });

  it('returns the identical description for both hosts', () => {
    const apply = p(fixture(APPLY)).description;
    expect(apply).toBeTruthy();
    expect(p(fixture(JOBS)).description).toBe(apply);
  });

  it('keeps every body section when JSON-LD is missing, not just the first', () => {
    for (const name of [APPLY, JOBS]) {
      const description = p(withoutJsonLd(fixture(name))).description ?? '';
      expect(description).toContain('In this position'); // description
      expect(description).toContain('Experience building web applications'); // requirements
      expect(description).toContain('Vacation: 10 business days'); // benefits
      // The employer blurb repeats across every posting they run — including it
      // would dilute the fingerprint that separates their jobs from each other.
      expect(description).not.toContain('Onyx Bridge offers the opportunity');
    }
  });
});

describe('workableHandler.parseWorkTypes', () => {
  it('reads the workplace badge on both hosts', () => {
    expect(workableHandler.parseWorkTypes!(fixture(APPLY))).toEqual(['remote']);
    expect(workableHandler.parseWorkTypes!(fixture(JOBS))).toEqual(['remote']);
  });

  // Workable marks hybrid postings TELECOMMUTE too, so the JSON-LD cannot stand
  // in for a badge the page did not render.
  it('is unknown when the badge is gone, though the JSON-LD reads TELECOMMUTE', () => {
    const noBadge = fixture(JOBS).replace(/data-ui="overview-workplace"/g, 'data-ui="x"');
    expect(noBadge).toContain('TELECOMMUTE');
    expect(workableHandler.parseWorkTypes!(noBadge)).toEqual([]);
  });

  it('returns null for HTML with neither signal', () => {
    expect(workableHandler.parseWorkTypes!('<div>Full Stack Engineer</div>')).toEqual([]);
  });
});

// The bug this guards: a Google sweep surfaced both hosts' copy of this job in
// one run and emailed it twice. The two pages parsed to a 2010-char page-text
// blob and an 893-char first-section snippet — 21 bits apart, over the
// threshold of 10 — so the deduper read them as different jobs.
describe('workable cross-host simhash dedup', () => {
  const fingerprint = (html: string) => {
    const { title, description } = workableHandler.parseDetailPage!(html);
    return computeSimhash(`${title}\n${description}`);
  };

  it('fingerprints both hosts identically', () => {
    expect(fingerprint(fixture(APPLY))).toBe(fingerprint(fixture(JOBS)));
  });

  it('stays inside the dedup threshold without JSON-LD to lean on', () => {
    const distance = hammingDistance(
      fingerprint(withoutJsonLd(fixture(APPLY))),
      fingerprint(withoutJsonLd(fixture(JOBS))),
    );
    expect(distance).toBeLessThanOrEqual(config.simhashThreshold);
  });
});

describe('workableHandler.parseLocation on the careers page', () => {
  it('reads data-ui="job-location" where there is no overview cell', () => {
    expect(workableHandler.parseLocation!(fixture(APPLY))).toBe('Brazil');
    expect(workableHandler.parseLocation!(fixture(JOBS))).toBe('Brazil');
  });
});

describe('extractDescriptionSections', () => {
  it('concatenates every match instead of stopping at the first', () => {
    const html =
      '<div class="s">First section text that is long enough to count.</div><div class="s">Second section text that is also long enough.</div>';
    expect(extractDescriptionSections(html, ['.s'])).toBe(
      'First section text that is long enough to count.\n\nSecond section text that is also long enough.',
    );
  });

  it('does not double text when two selectors hit the same element', () => {
    const html =
      '<div class="s" data-ui="body">Only counted once even with two selectors matching.</div>';
    expect(extractDescriptionSections(html, ['[data-ui="body"]', '.s'])).toBe(
      'Only counted once even with two selectors matching.',
    );
  });

  it('skips a match nested inside an earlier one', () => {
    const html =
      '<div class="outer">Outer section text, comfortably past the length floor. <p class="inner">Inner text.</p></div>';
    expect(extractDescriptionSections(html, ['.outer', '.inner'])).toBe(
      'Outer section text, comfortably past the length floor.\n\nInner text.',
    );
  });

  it('returns null when the combined text is too short', () => {
    expect(extractDescriptionSections('<div class="s">tiny</div>', ['.s'])).toBeNull();
  });
});

describe('workablePostingPage', () => {
  const UUID = '0d8522ee-b932-4a85-9b2d-6b8ddc88c423';

  it.each([
    [
      `https://jobs.workable.com/jobs/${UUID}.md?ref=reactjobs.io`,
      `https://jobs.workable.com/view/${UUID}`,
    ],
    [`https://jobs.workable.com/jobs/${UUID}`, `https://jobs.workable.com/view/${UUID}`],
    [
      `https://jobs.workable.com/jobs/${UUID.toUpperCase()}.MD`,
      `https://jobs.workable.com/view/${UUID.toUpperCase()}`,
    ],
    [
      'https://apply.workable.com/seeq/jobs/view/057E2012B1.md?ref=reactjobs.io',
      'https://apply.workable.com/seeq/j/057E2012B1/',
    ],
    [
      'https://apply.workable.com/seeq/jobs/view/057E2012B1',
      'https://apply.workable.com/seeq/j/057E2012B1/',
    ],
  ])('reads the feed %s as the posting %s', (feed, posting) => {
    expect(workablePostingPage(feed)).toBe(posting);
  });

  it.each([
    `https://jobs.workable.com/view/${UUID}`,
    'https://jobs.workable.com/view/2EQfrP9F4GgPZdtCTBCx3B/senior-engineer',
    'https://apply.workable.com/acme/j/ABC123DEF/',
    `https://example.com/jobs/${UUID}.md`,
    `https://jobs.workable.com/jobs/${UUID}/apply`,
    'https://apply.workable.com/seeq/jobs/view/057E2012B1/apply',
    'https://apply.workable.com/seeq/',
    'not a url',
  ])('leaves %s as listed', (url) => {
    expect(workablePostingPage(url)).toBe(url);
  });
});
