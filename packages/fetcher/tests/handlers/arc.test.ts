import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { arcHandler } from '#src/handlers/arc.js';
import { domTimeline } from '#tests/fake-dom.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const parse = (html: string) => arcHandler.parseListPageLinks!(html);

describe('arcHandler.parseListPageLinks', () => {
  it('extracts absolute job URLs from live fixture', () => {
    const links = parse(fixture('arc.dev-list.html'));
    expect(links.length).toBeGreaterThan(10);
    for (const url of links) {
      expect(url).toMatch(/^https:\/\/arc\.dev\/dashboard\/d\/(?:remote-jobs|verified-jobs)\//);
    }
  });

  it('resolves relative hrefs to absolute URLs', () => {
    const html = `
      <a class="job-title" href="/dashboard/d/remote-jobs/abc123def">Job A</a>
      <a class="job-title" href="https://arc.dev/dashboard/d/remote-jobs/xyz789ghi">Job B</a>
    `;
    const links = parse(html);
    expect(links).toHaveLength(2);
    expect(links[0]).toBe('https://arc.dev/dashboard/d/remote-jobs/abc123def');
    expect(links[1]).toBe('https://arc.dev/dashboard/d/remote-jobs/xyz789ghi');
  });

  it('deduplicates identical URLs', () => {
    const html = `
      <a class="job-title" href="/dashboard/d/remote-jobs/abc123def">Job A</a>
      <a class="job-title" href="/dashboard/d/remote-jobs/abc123def">Job A (dup)</a>
    `;
    expect(parse(html)).toHaveLength(1);
  });

  it('ignores non-job-title links', () => {
    const html = `
      <a href="/dashboard/d/full-time-jobs/browse">Full time</a>
      <a href="/companies">Companies</a>
      <a class="job-title" href="/dashboard/d/remote-jobs/abc123def">Real Job</a>
    `;
    const links = parse(html);
    expect(links).toHaveLength(1);
  });
});

describe('arcHandler.waitForDetailContent', () => {
  // Measured live 2026-09-23: "Loading...", then the nav alone, then the posting
  // column 1.3-1.6 s after navigation, with no main-content root at any stage.
  it('holds out for the posting column past the loading view and the bare nav', async () => {
    const loading = { body: 13_210 };
    const nav = { body: 13_636 };
    const posting = { body: 21_221, '#tab-job-details': 5_022 };
    const evaluate = domTimeline([loading, loading, nav, nav, nav, posting]);
    await arcHandler.waitForDetailContent!(evaluate);
    expect(evaluate.mock.calls.length).toBeGreaterThanOrEqual(8);
  });
});

describe('arcHandler.parseDetailPage', () => {
  const p = (html: string) => arcHandler.parseDetailPage!(html);

  it('extracts title from h1', () => {
    const html = `<html><body><h1>Senior Software Engineer</h1><p>2 days ago</p></body></html>`;
    expect(p(html).title).toBe('Senior Software Engineer');
  });

  it('extracts relative date from body text', () => {
    expect(p(`<body><h1>Job</h1><span>3 days ago</span></body>`).date).toBe('3 days ago');
    expect(p(`<body><h1>Job</h1><span>today</span></body>`).date).toBe('today');
    expect(p(`<body><h1>Job</h1><span>2 hours ago</span></body>`).date).toBe('2 hours ago');
  });

  it('reads a single unit spelled as a word, as arc writes a day-old posting', () => {
    const details = (age: string) =>
      p(`<body><h1>Job</h1><div class="details">Permanent role ${age} SaveApply now</div></body>`);
    expect(details('a day ago').date).toBe('a day ago');
    expect(details('an hour ago').date).toBe('an hour ago');
    expect(details('a month ago').date).toBe('a month ago');
  });

  it('returns undefined date when no relative date found', () => {
    expect(p(`<body><h1>Job</h1></body>`).date).toBeUndefined();
  });

  it('prefers the posting date in the details column over one inside the description', () => {
    const html = `<body><h1>Job</h1>
      <div class="details">4 days ago</div>
      <div id="tab-job-details">${'We shipped this 3 months ago and are still growing. '.repeat(3)}</div>
    </body>`;
    expect(p(html).date).toBe('4 days ago');
  });

  // Arc's left column is its OWN generated summary, not the employer's words:
  // "Not open to candidates in <your country>" is derived from whichever regions
  // the employer ticked and shows up on globally-hired roles too. Sending it to
  // the classifiers made a posting read as a statement about the applicant's
  // country. The description must be the employer's text only.
  describe('live fixture (Copper Bison "Sr Full Stack Engineer")', () => {
    const parsed = p(fixture('arc-detail.html'));

    it('scopes the description to the posting, excluding Arc chrome', () => {
      expect(parsed.description).toBeTruthy();
      expect(parsed.description!.length).toBeGreaterThan(1000);
      expect(parsed.description).toMatch(/Copper Bison, headquartered in Scottsdale/);
    });

    it('excludes the auto-generated "Not open to candidates in <country>" label', () => {
      expect(parsed.description).not.toMatch(/Not open to candidates/i);
      // …which IS present in the page, so this proves scoping, not absence.
      expect(fixture('arc-detail.html')).toMatch(/Not open to candidates in Georgia/i);
    });

    it('excludes the rest of the generated summary column', () => {
      for (const chrome of [/Salary Estimate/i, /visa required/i, /See all remote locations/i]) {
        expect(parsed.description).not.toMatch(chrome);
      }
    });

    it('reads title and company', () => {
      expect(parsed.title).toBe('Sr Full Stack Engineer');
      expect(parsed.company).toBe('Copper Bison');
    });
  });
});
