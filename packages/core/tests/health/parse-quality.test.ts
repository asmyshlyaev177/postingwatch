import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { config } from '#src/config.js';
import { closeDb, openDb } from '#src/db.js';
import { submitJob } from '#src/jobs.js';
import {
  jobParseSignals,
  jobSignals,
  siteParseQuality,
  titleContentWords,
  windowSignals,
} from '#src/health/parse-quality.js';
import type { SignalRow } from '#src/health/parse-quality.js';
import type { JobFacts } from '#src/types.js';

// Both clear the 200-char parsed floor; only ROLE names the job the title names.
const ROLE = 'Frontend work: build customer-facing dashboards in React and TypeScript. '.repeat(5);
const BLURB = 'Enterprises have millions of interactions a year and monitor few of them. '.repeat(
  4,
);

const floor = config.relevanceMinChars;
beforeEach(() => {
  config.relevanceMinChars = 800;
});
afterEach(() => {
  config.relevanceMinChars = floor;
});

describe('titleContentWords', () => {
  it('keeps the words that name the role, not the seniority or the company', () => {
    expect(titleContentWords('Customer Success Manager at Intryc', 'Intryc')).toEqual([
      'customer',
      'success',
    ]);
    expect(titleContentWords('Senior Frontend Engineer (React, TypeScript)')).toEqual([
      'frontend',
      'react',
      'typescript',
    ]);
    expect(titleContentWords('Software Engineer')).toEqual([]);
  });
});

describe('jobSignals', () => {
  const signalsOf = (title: string, description: string, over: Partial<SignalRow> = {}) =>
    jobSignals({
      id: 1,
      site: 'x',
      url: 'https://x/1',
      title,
      company: 'Acme',
      description,
      textChars: 2000,
      skipClassification: null,
      botBlocked: null,
      ...over,
    });

  it('finds a title word in the role text and none in a company blurb', () => {
    expect(signalsOf('Frontend Developer', ROLE).titleInDescription).toBe(true);
    expect(signalsOf('Brand Editorial Lead', BLURB).titleInDescription).toBe(false);
  });

  it('cannot judge an unparsed description or a title with no content word', () => {
    expect(signalsOf('Frontend Developer', 'short').titleInDescription).toBeNull();
    expect(signalsOf('Software Engineer', ROLE).titleInDescription).toBeNull();
    expect(signalsOf('Frontend Developer', ROLE)).toMatchObject({
      titleChars: 18,
      descriptionChars: ROLE.length,
      textChars: 2000,
    });
  });

  it('reads how the page loaded: status-only, unloaded, unparsed or parsed', () => {
    expect(signalsOf('Frontend Developer', ROLE, { skipClassification: 1 }).kind).toBe('status');
    expect(signalsOf('Frontend Developer', ROLE, { botBlocked: 1 }).kind).toBe('unloaded');
    expect(signalsOf('Frontend Developer', 'short', { textChars: 799 }).kind).toBe('unloaded');
    // A short posting, or one whose description came from JSON-LD over a sparse page, loaded.
    expect(signalsOf('Frontend Developer', ROLE, { textChars: 217 }).kind).toBe('parsed');
    expect(signalsOf('Frontend Developer', 'short').kind).toBe('unparsed');
    expect(signalsOf('Frontend Developer', ROLE).kind).toBe('parsed');
    // Nothing loaded, so nothing to judge, whatever the description holds.
    expect(signalsOf('Frontend Developer', ROLE, { botBlocked: 1 }).titleInDescription).toBeNull();
  });
});

describe('windowSignals + siteParseQuality', () => {
  beforeEach(() => openDb(':memory:'));
  afterEach(() => closeDb());

  // Page text carries the site's chrome around the posting, well over the floor.
  const facts = (n: number, site: string, title: string, description: string): JobFacts => ({
    url: `https://${site}/jobs/${n}`,
    site,
    title,
    company: 'Acme',
    text: `${title}\n${description}\nfooter`.padEnd(2000, ' nav'),
    description,
  });

  it('counts the window per site by how each page read, so a broken handler stands out', () => {
    const DAY = 86_400_000;
    submitJob(facts(1, 'blurb.test', 'Brand Editorial Lead', BLURB));
    submitJob(facts(2, 'blurb.test', 'Marketing Role', BLURB));
    submitJob(facts(3, 'blurb.test', 'Software Engineer', BLURB)); // no word to look for
    submitJob(facts(4, 'good.test', 'Frontend Developer', ROLE));
    submitJob(facts(5, 'good.test', 'React Engineer', 'short')); // unparsed
    submitJob(facts(6, 'good.test', 'Frontend Developer', ROLE), Date.now() - 10 * DAY);
    // Status-only: vouched for, never parsed, so it carries no signal.
    submitJob({ ...facts(7, 'status.test', 'New matches', ''), skipClassification: true });
    // Never loaded: a login shell and a bot wall are site health, not the handler's.
    submitJob({ ...facts(8, 'good.test', 'Frontend Developer', ''), text: 'Log in to continue' });
    submitJob({ ...facts(9, 'good.test', 'Frontend Developer', ROLE), botWall: 'challenge' });

    const since = Date.now() - 7 * DAY;
    const quality = siteParseQuality(windowSignals(since));
    expect(
      quality.map((q) => [
        q.site,
        q.total,
        q.statusOnly,
        q.unloaded,
        q.unparsed,
        q.parsed,
        q.judged,
        q.titleMissing,
      ]),
    ).toEqual([
      ['good.test', 4, 0, 2, 1, 1, 1, 0],
      ['blurb.test', 3, 0, 0, 0, 3, 2, 2],
      ['status.test', 1, 1, 0, 0, 0, 0, 0],
    ]);
    expect(quality[1].medianDescriptionChars).toBe(BLURB.length);
    // The loaded pages only, as the CLI lists them behind a row.
    expect(jobParseSignals(since, 'good.test').map((s) => s.id)).toEqual([4, 5]);
    expect(jobParseSignals(0)).toHaveLength(6);
    expect(windowSignals(0)).toHaveLength(9);
  });
});
