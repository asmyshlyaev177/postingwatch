import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let dataDir: string;
let activeSites: string[];

/** Every site name the suite records; a test narrows it to simulate a disable. */
const ALL_SITES = ['a', 'b', 'parser', 'blank', 'my.greenhouse.io', 'remotefirstjobs.com'];

vi.mock('@postingwatch/core/config', () => ({
  config: {
    get dataDir() {
      return dataDir;
    },
    siteHealthZeroRuns: 2,
  },
}));

vi.mock('#src/sites.js', () => ({
  loadSiteConfigs: () => activeSites.map((name) => ({ name })),
}));

const { recordRun } = await import('#src/site-health.js');
const { degradedSites, loadHealth } = await import('@postingwatch/core/health/site-health');

type Result = Parameters<typeof recordRun>[0][number];

const site = (name: string) => ({ key: name, name, url: `https://${name}`, enabled: true });
const result = (name: string, extra: Partial<Result> = {}): Result => ({
  site: site(name),
  submitted: 0,
  ...extra,
});

const ok = (name: string, jobLinks = 5, links = 20): Result =>
  result(name, { linkStats: { links, jobLinks } });
const zero = (name: string, links = 17): Result =>
  result(name, { linkStats: { links, jobLinks: 0 } });

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-health-'));
  activeSites = [...ALL_SITES];
});
afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('recordRun', () => {
  it('counts consecutive zero-job-link runs', () => {
    recordRun([zero('a')]);
    expect(loadHealth().a.zeroRuns).toBe(1);
    recordRun([zero('a')]);
    recordRun([zero('a')]);
    expect(loadHealth().a.zeroRuns).toBe(3);
  });

  it('resets the streak as soon as the handler parses a link again', () => {
    recordRun([zero('a')]);
    recordRun([zero('a')]);
    recordRun([ok('a')]);
    expect(loadHealth().a.zeroRuns).toBe(0);
    expect(loadHealth().a.lastJobLinksAt).toBeTruthy();
  });

  it('keeps zeroSince pinned to the start of the streak', () => {
    recordRun([zero('a')], new Date('2026-07-01T00:00:00Z'));
    recordRun([zero('a')], new Date('2026-07-02T00:00:00Z'));
    expect(loadHealth().a.zeroSince).toBe('2026-07-01T00:00:00.000Z');
  });

  // A failed/blocked run says nothing about whether the parser still works, and
  // already surfaces as a run error — counting it would double-report and
  // manufacture a fake streak.
  it.each([
    ['error', { error: 'boom' }],
    ['authRequired', { authRequired: true }],
    ['botBlocked', { botBlocked: true }],
  ])('leaves the streak untouched on a %s run', (_label, extra) => {
    recordRun([zero('a')]);
    recordRun([result('a', extra)]);
    expect(loadHealth().a.zeroRuns).toBe(1);
  });

  it('records the wall a run hit, when it began and where it landed, beside the streak', () => {
    recordRun([zero('a')], new Date('2026-07-01T00:00:00Z'));
    recordRun(
      [result('a', { authRequired: true, landedUrl: 'https://a/login' })],
      new Date('2026-07-02T00:00:00Z'),
    );
    expect(loadHealth().a).toEqual({
      zeroRuns: 1,
      zeroSince: '2026-07-01T00:00:00.000Z',
      lastLinks: 17,
      wall: { kind: 'auth', since: '2026-07-02T00:00:00.000Z', landedUrl: 'https://a/login' },
    });
  });

  it('names a bot challenge apart from a login wall, on a site with no record yet', () => {
    recordRun([result('a', { botBlocked: true })], new Date('2026-07-01T00:00:00Z'));
    expect(loadHealth().a).toEqual({
      zeroRuns: 0,
      wall: { kind: 'bot', since: '2026-07-01T00:00:00.000Z' },
    });
  });

  it('keeps the wall pinned to its first run while every run is walled', () => {
    recordRun([result('a', { authRequired: true })], new Date('2026-07-01T00:00:00Z'));
    recordRun(
      [result('a', { authRequired: true, landedUrl: 'https://a/sso' })],
      new Date('2026-07-02T00:00:00Z'),
    );
    expect(loadHealth().a.wall).toEqual({
      kind: 'auth',
      since: '2026-07-01T00:00:00.000Z',
      landedUrl: 'https://a/sso',
    });
  });

  it.each([
    ['job links', ok('a')],
    ['zero links', zero('a')],
    ['a status-only answer', result('a')],
  ])('clears the wall once a run gets past it with %s', (_label, through) => {
    recordRun([result('a', { authRequired: true })]);
    recordRun([through]);
    expect(loadHealth().a.wall).toBeUndefined();
  });

  // An error page or a crashed tab says nothing about whether the login came back.
  it('keeps the wall through a run that errored', () => {
    recordRun([result('a', { authRequired: true })]);
    recordRun([result('a', { error: 'boom' })]);
    expect(loadHealth().a.wall?.kind).toBe('auth');
  });

  // Indeed's four searches share one hostname; a walled one loses its postings
  // even while another search still gets through.
  it.each([
    ['after', [ok('a'), result('a', { authRequired: true })]],
    ['before', [result('a', { authRequired: true }), ok('a')]],
  ])('reads a site as walled when any of its listings is, one walled %s one through', (_l, run) => {
    recordRun(run);
    expect(loadHealth().a.wall?.kind).toBe('auth');
    expect(loadHealth().a.lastJobLinksAt).toBeTruthy();
  });

  it('ignores status-only sites that never report linkStats', () => {
    recordRun([result('status')]);
    expect(loadHealth().status).toBeUndefined();
  });

  it('tracks sites independently', () => {
    recordRun([zero('a'), ok('b')]);
    recordRun([zero('a'), ok('b')]);
    const state = loadHealth();
    expect(state.a.zeroRuns).toBe(2);
    expect(state.b.zeroRuns).toBe(0);
  });

  it('starts clean when the state file is missing or corrupt', () => {
    fs.writeFileSync(path.join(dataDir, 'site-health.json'), 'not json');
    expect(loadHealth()).toEqual({});
    recordRun([zero('a')]);
    expect(loadHealth().a.zeroRuns).toBe(1);
  });

  it('persists across process restarts (state is on disk, not in memory)', () => {
    recordRun([zero('a')]);
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'site-health.json'), 'utf8'));
    expect(raw.a.zeroRuns).toBe(1);
  });
});

describe('degradedSites', () => {
  it('stays quiet below the threshold — one bad run is a blip, not a break', () => {
    recordRun([zero('a')]);
    expect(degradedSites()).toEqual([]);
  });

  it('flags a site once it reaches the threshold', () => {
    recordRun([zero('a')]);
    recordRun([zero('a')]);
    expect(degradedSites().map((d) => d.site)).toEqual(['a']);
  });

  it('separates a broken parser from a page that never rendered', () => {
    recordRun([zero('parser', 17), zero('blank', 0)]);
    recordRun([zero('parser', 17), zero('blank', 0)]);
    const byName = Object.fromEntries(degradedSites().map((d) => [d.site, d.reason]));
    expect(byName.parser).toBe('no-job-links');
    expect(byName.blank).toBe('empty-page');
  });

  it('sorts the worst offender first', () => {
    recordRun([zero('a'), zero('b')]);
    recordRun([zero('a'), zero('b')]);
    recordRun([zero('a')]);
    expect(degradedSites()[0].site).toBe('a');
  });

  it('clears once the handler is fixed', () => {
    recordRun([zero('a')]);
    recordRun([zero('a')]);
    expect(degradedSites()).toHaveLength(1);
    recordRun([ok('a')]);
    expect(degradedSites()).toEqual([]);
  });

  // Commenting a URL out of the job sites stops recordRun from ever touching its
  // entry, so a stale streak would warn about a site that no longer runs.
  it('forgets a site that is no longer configured', () => {
    recordRun([zero('a'), zero('b')]);
    recordRun([zero('a'), zero('b')]);
    expect(
      degradedSites()
        .map((d) => d.site)
        .sort(),
    ).toEqual(['a', 'b']);

    activeSites = activeSites.filter((n) => n !== 'a');
    recordRun([zero('b')]);
    expect(degradedSites().map((d) => d.site)).toEqual(['b']);
    expect(loadHealth()).not.toHaveProperty('a');
  });

  it('honours an explicit threshold override', () => {
    recordRun([zero('a')]);
    recordRun([zero('a')]);
    expect(degradedSites(undefined, 5)).toEqual([]);
    expect(degradedSites(undefined, 2)).toHaveLength(1);
  });
});

// The failure this guard exists for: greenhouse loaded fine and returned 17
// links every run, none of which parsed as jobs, for 9 runs straight.
describe('regression — the my.greenhouse.io failure shape', () => {
  it('would have flagged it on the second run', () => {
    recordRun([zero('my.greenhouse.io', 17), ok('remotefirstjobs.com')]);
    expect(degradedSites()).toEqual([]);

    recordRun([zero('my.greenhouse.io', 17), ok('remotefirstjobs.com')]);
    const [d] = degradedSites();
    expect(d.site).toBe('my.greenhouse.io');
    expect(d.reason).toBe('no-job-links');
    expect(d.lastLinks).toBe(17);
  });
});
