import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { config } from '#src/config.js';
import { closeDb, openDb } from '#src/db.js';
import { submitJob } from '#src/jobs.js';
import { siteReport } from '#src/health/site-report.js';
import type { HealthState } from '#src/health/site-health.js';
import type { JobFacts } from '#src/types.js';
import { SITE_PROBLEMS } from '#src/health/site-problems.js';

const ROLE = 'Frontend work: build customer-facing dashboards in React and TypeScript. '.repeat(5);
const BLURB = 'Enterprises have millions of interactions a year and monitor few of them. '.repeat(
  4,
);
const DAY = 86_400_000;
const NOW = '2026-09-23T07:00:00.000Z';
const daysBefore = (n: number): string => new Date(Date.parse(NOW) - n * DAY).toISOString();

const facts = (site: string, n: number, title: string, description: string): JobFacts => ({
  url: `https://${site}/jobs/${n}`,
  site,
  title,
  company: 'Acme',
  text: `${title}\n${description}\nfooter`.padEnd(2000, ' nav'),
  description,
});
const role = (site: string, n: number) => facts(site, n, 'Frontend Developer', ROLE);
const blurb = (site: string, n: number) => facts(site, n, 'Brand Editorial Lead', BLURB);
const unparsed = (site: string, n: number) => facts(site, n, 'Frontend Developer', '');
const shell = (site: string, n: number) => ({ ...unparsed(site, n), text: 'Log in to continue' });

function seed(site: string, n: number, make: (site: string, i: number) => JobFacts): void {
  for (let i = 1; i <= n; i++) submitJob(make(site, i));
}
/** The first `bad` postings one way, the rest healthy. */
const mixed =
  (bad: number, make: typeof role) =>
  (site: string, i: number): JobFacts =>
    i <= bad ? make(site, i) : role(site, i);

const HEALTH: HealthState = {
  'good.test': { zeroRuns: 0, lastJobLinksAt: NOW },
  'quiet.test': { zeroRuns: 2, lastJobLinksAt: daysBefore(1), zeroSince: NOW, lastLinks: 40 },
  'stale.test': { zeroRuns: 0, lastJobLinksAt: daysBefore(4) },
  'fresh.test': { zeroRuns: 1, lastJobLinksAt: daysBefore(2) },
};

const floor = config.relevanceMinChars;
const streak = config.siteHealthZeroRuns;
beforeEach(() => {
  openDb(':memory:');
  config.relevanceMinChars = 800;
  config.siteHealthZeroRuns = 2;
});
afterEach(() => {
  config.relevanceMinChars = floor;
  config.siteHealthZeroRuns = streak;
  closeDb();
});

describe('siteReport', () => {
  it('names each failure by how it shows, and only past the sample floor', () => {
    seed('good.test', 6, role);
    seed('shell.test', 6, mixed(4, shell));
    seed('blurb.test', 6, mixed(4, blurb));
    seed('noselector.test', 6, mixed(3, unparsed));
    seed('tiny.test', 2, unparsed); // every page unparsed, too few to read

    const report = siteReport(0, HEALTH);
    expect(Object.fromEntries(report.map((r) => [r.site, r.problems]))).toEqual({
      'shell.test': [SITE_PROBLEMS.pagesUnloaded],
      'blurb.test': [],
      'noselector.test': [SITE_PROBLEMS.descriptionUnparsed],
      'quiet.test': [SITE_PROBLEMS.noJobLinks],
      'stale.test': [SITE_PROBLEMS.listingStale],
      'good.test': [],
      'fresh.test': [],
      'tiny.test': [],
    });
    expect(report.map((r) => r.site)).toEqual([
      'noselector.test',
      'shell.test',
      'quiet.test',
      'stale.test',
      'blurb.test',
      'good.test',
      'tiny.test',
      'fresh.test',
    ]);

    const shells = report.find((r) => r.site === 'shell.test');
    expect(shells).toMatchObject({ total: 6, unloaded: 4, parsed: 2, listing: null });
    expect(shells?.samples.unloaded.map((s) => s.textChars)).toEqual([18, 18, 18, 18]);
    const blurbs = report.find((r) => r.site === 'blurb.test');
    expect(blurbs?.samples.titleMissing).toHaveLength(4);
    expect(blurbs?.samples.titleMissing[0]).toMatchObject({
      title: 'Brand Editorial Lead',
      url: 'https://blurb.test/jobs/1',
      descriptionHead: BLURB.slice(0, 60),
    });
    expect(report.find((r) => r.site === 'quiet.test')).toMatchObject({
      total: 0,
      listing: HEALTH['quiet.test'],
    });
  });

  it('flags pages unloaded past 30%, and not at 30%', () => {
    seed('unloaded-at.test', 10, mixed(3, shell));
    seed('unloaded-past.test', 10, mixed(4, shell));

    const report = siteReport(0, {});
    expect(Object.fromEntries(report.map((r) => [r.site, r.problems]))).toEqual({
      'unloaded-at.test': [],
      'unloaded-past.test': [SITE_PROBLEMS.pagesUnloaded],
    });
  });

  it('counts descriptions without a title word, and never names it a problem', () => {
    seed('blurb.test', 10, blurb);

    const [report] = siteReport(0, {});
    expect(report).toMatchObject({ judged: 10, titleMissing: 10, problems: [], shares: {} });
    expect(report.samples.titleMissing).toHaveLength(5);
  });

  // The dashboard's Mark read compares these, so a share is what the threshold was read on.
  it('carries the share behind each parse problem, and none behind a listing problem', () => {
    seed('shell.test', 6, mixed(4, shell));
    seed('blurb.test', 6, mixed(4, blurb));
    seed('noselector.test', 6, mixed(3, unparsed));
    seed('good.test', 6, role);

    const shares = Object.fromEntries(siteReport(0, HEALTH).map((r) => [r.site, r.shares]));
    expect(shares).toEqual({
      'shell.test': { [SITE_PROBLEMS.pagesUnloaded]: 4 / 6 },
      'blurb.test': {},
      'noselector.test': { [SITE_PROBLEMS.descriptionUnparsed]: 3 / 6 },
      'quiet.test': {},
      'stale.test': {},
      'good.test': {},
      'fresh.test': {},
    });
  });

  it('keeps the first five postings behind a count', () => {
    seed('shell.test', 8, shell);
    const [site] = siteReport(0, {});
    expect(site.unloaded).toBe(8);
    expect(site.samples.unloaded.map((s) => s.id)).toEqual([1, 2, 3, 4, 5]);
  });

  // A walled run never touches the streak, so a listing walled for days used to
  // read as stale, and one walled after a zero streak as a broken parser.
  it('names a walled listing by its wall, over the staleness or streak it would read as', () => {
    const since = daysBefore(1);
    const walled: HealthState = {
      ...HEALTH,
      'stale.test': { ...HEALTH['stale.test'], wall: { kind: 'auth', since } },
      'quiet.test': { ...HEALTH['quiet.test'], wall: { kind: 'bot', since } },
    };
    const report = siteReport(0, walled);
    const byName = Object.fromEntries(report.map((r) => [r.site, r]));
    expect(byName['stale.test'].problems).toEqual([SITE_PROBLEMS.authWall]);
    expect(byName['quiet.test'].problems).toEqual([SITE_PROBLEMS.botWall]);
    expect(byName['stale.test'].shares).toEqual({});
    expect(byName['stale.test'].listing?.wall).toEqual({ kind: 'auth', since });
  });

  it('reads staleness against the newest working listing, never the clock', () => {
    // Nothing fetched for over a week: every listing is old, none is behind the others.
    const idle: HealthState = {
      'a.test': { zeroRuns: 0, lastJobLinksAt: daysBefore(10) },
      'b.test': { zeroRuns: 0, lastJobLinksAt: daysBefore(11) },
    };
    expect(siteReport(0, idle).flatMap((r) => r.problems)).toEqual([]);
  });
});
