import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('#src/debug.js', () => ({
  log: vi.fn(),
  logEvent: vi.fn(),
  withSite: (_s: string, fn: () => unknown) => fn(),
  newRunId: () => 'run',
}));
vi.mock('#src/notifier.js', () => ({
  sendNotification: vi.fn().mockResolvedValue(undefined),
  sendEntryTelegram: vi.fn().mockResolvedValue(undefined),
  notifyDesktop: vi.fn(),
}));

import { config } from '#src/config.js';
import { closeDb, getDb, openDb } from '#src/db.js';
import { markFetchActive, markFetchIdle, runDigest, scheduleDigest } from '#src/digest.js';
import {
  countJobs,
  sinceOfDays,
  filterLinks,
  getJob,
  listJobs,
  releaseLinkClaims,
  submitJob,
} from '#src/jobs.js';
import type { JobRow } from '#src/jobs.js';
import {
  claimNextJob,
  completeJob,
  failJob,
  mergeJob,
  queueCounts,
  recoverProcessing,
} from '#src/queue.js';
import { findUrl } from '#src/urls.js';
import { sendNotification } from '#src/notifier.js';
import type { JobFacts, SiteResult } from '#src/types.js';

const A = 'https://example.com/jobs/1001';
const B = 'https://example.com/jobs/1002';
const C = 'https://other.test/jobs/2001';
const FINAL = 'https://example.com/jobs/final';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 'React developer' is too thin a page for a ghost verdict either way. */
const UNREAD = { verdict: 'unknown', signals: [] };
const BODY = 'Build dashboards in React and TypeScript. '.repeat(6);

const facts = (url: string, extra: Partial<JobFacts> = {}): JobFacts => ({
  url,
  site: 'example',
  text: 'React developer',
  ...extra,
});

const queued = (url: string, extra?: Partial<JobFacts>, now?: number): number => {
  const r = submitJob(facts(url, extra), now);
  if (r.status !== 'queued') throw new Error(`expected queued, got ${r.status}`);
  return r.id;
};

const row = (id: number) =>
  getDb().prepare('SELECT * FROM jobs WHERE id = ?').get(id) as JobRow | undefined;

beforeEach(() => {
  openDb(':memory:');
  vi.clearAllMocks();
  config.ghostAsDropped = false;
});

afterEach(() => closeDb());

describe('filterLinks', () => {
  it('returns everything as unseen on an empty record', () => {
    expect(filterLinks([A, B])).toEqual({ unseen: [A, B] });
  });

  it('leaves out links on record and keeps them from aging', () => {
    const id = queued(A);
    getDb().prepare('UPDATE urls SET last_seen_at = 1').run();
    expect(filterLinks([`${A}?ref=list`, B], 500)).toEqual({ unseen: [B] });
    expect(getDb().prepare('SELECT last_seen_at FROM urls WHERE url = ?').get(A)).toEqual({
      last_seen_at: 500,
    });
    expect(findUrl(A)?.jobId).toBe(id);
  });

  it('leaves out a link another site of the same fetch already claimed, by canonical URL', () => {
    expect(filterLinks([A]).unseen).toEqual([A]);
    const otherShape = 'https://example.com/careers/1001-dev';
    expect(filterLinks([`${A}?ref=other`, otherShape, B]).unseen).toEqual([otherShape, B]);
  });

  it('frees a claim nobody submitted after six hours', () => {
    filterLinks([A], 1000);
    expect(filterLinks([A], 1000 + 5 * HOUR).unseen).toEqual([]);
    expect(filterLinks([A], 1000 + 6 * HOUR).unseen).toEqual([A]);
  });

  it('frees every claim when the fetch that made them is over', () => {
    filterLinks([A, B], 1000);
    releaseLinkClaims();
    expect(filterLinks([A, B], 1001).unseen).toEqual([A, B]);
  });
});

describe('submitJob', () => {
  it('queues the facts and puts the listed and landed URLs on record', () => {
    const id = queued(A, { title: 'Dev', resolvedUrl: FINAL });
    expect(row(id)).toMatchObject({ status: 'pending', site: 'example', url: FINAL, title: 'Dev' });
    expect(findUrl(A)?.jobId).toBe(id);
    expect(findUrl(FINAL)?.jobId).toBe(id);
    expect(getJob(id)?.urls.sort()).toEqual([A, FINAL]);
  });

  it('answers known, naming the job, for a URL or landing page on record', () => {
    const id = queued(A, { resolvedUrl: FINAL });
    expect(submitJob(facts(`${A}?utm=x`))).toEqual({
      status: 'known',
      id,
      ghost: UNREAD,
      jobStatus: 'pending',
    });
    expect(submitJob(facts(B, { resolvedUrl: FINAL }))).toEqual({
      status: 'known',
      id,
      ghost: UNREAD,
      jobStatus: 'pending',
    });
    expect(queueCounts()).toEqual({ pending: 1, processing: 0 });
  });

  // A closed posting redirects to its board, which is on record: unless the listed URL goes on
  // record too, every fetch offers it again (two Workable postings, 2026-10-03).
  it('puts a new listed URL or landing page on record under the job it matched', () => {
    const id = queued(A, { resolvedUrl: FINAL });
    submitJob(facts(B, { resolvedUrl: FINAL }));
    expect(findUrl(B)?.jobId).toBe(id);
    expect(filterLinks([B]).unseen).toEqual([]);
    const moved = 'https://example.com/careers/moved';
    submitJob(facts(A, { resolvedUrl: moved }));
    expect(findUrl(moved)?.jobId).toBe(id);
  });

  it('puts a listed URL on record when the landing page it matched has no job', () => {
    getDb().prepare('INSERT INTO urls (url, last_seen_at) VALUES (?, 1)').run(FINAL);
    submitJob(facts(B, { resolvedUrl: FINAL }));
    expect(findUrl(B)).not.toBeNull();
    expect(findUrl(B)?.jobId).toBeNull();
  });

  it('answers known with no job for a URL from before the jobs table', () => {
    getDb().prepare('INSERT INTO urls (url, last_seen_at) VALUES (?, 1)').run(A);
    expect(submitJob(facts(A))).toEqual({
      status: 'known',
      id: null,
      ghost: null,
      jobStatus: null,
    });
  });

  // The extension marks the posting from this answer, before any classification.
  it('answers with the ghost verdict it stored, and a known URL with the one on record', () => {
    const first = submitJob(facts(A, { posted: '3 months ago' }));
    const ghost = { verdict: 'ghost', signals: [{ id: 'stale', detail: expect.any(String) }] };
    expect(first).toEqual({ status: 'queued', id: expect.any(Number), ghost });
    expect(getJob(first.id!)?.ghost).toEqual(ghost);
    expect(submitJob(facts(`${A}?ref=feed`))).toEqual({
      status: 'known',
      id: first.id,
      ghost,
      jobStatus: 'pending',
    });
  });
});

// LinkedIn's guest page, which the fetcher reads, shows no workplace type; the signed-in page the
// extension reads does, and a posting reaches the store from both (job 429 and 897, 2026-11-05).
describe('a later reader stating the work types of a job on record', () => {
  const GUEST = 'https://uk.linkedin.com/jobs/view/react-developer-at-acme-4487248728';
  const SIGNED_IN = 'https://www.linkedin.com/jobs/view/4487248728/';
  const original = { workTypes: config.workTypes, allowedLocations: config.allowedLocations };

  beforeEach(() => {
    config.workTypes = ['remote'];
    config.allowedLocations = [];
  });

  afterEach(() => Object.assign(config, original));

  const storedFacts = (id: number): JobFacts => JSON.parse(row(id)!.facts) as JobFacts;
  const settledAs = (status: 'passed' | 'geo', extra: Partial<JobFacts> = {}): number => {
    const id = queued(GUEST, { site: 'www.linkedin.com', ...extra });
    claimNextJob();
    completeJob(
      id,
      status === 'geo' ? { status, reason: 'US only', locations: ['US'] } : { status },
    );
    return id;
  };
  const resubmit = (workTypes: JobFacts['workTypes'], extra: Partial<JobFacts> = {}) =>
    submitJob(facts(SIGNED_IN, { site: 'www.linkedin.com', workTypes, ...extra }));

  it('drops a passed job whose stated work type the settings reject, and keeps the facts', () => {
    const id = settledAs('passed');
    expect(resubmit(['on-site'])).toEqual({
      status: 'known',
      id,
      ghost: UNREAD,
      jobStatus: 'dropped',
    });
    expect(row(id)).toMatchObject({ status: 'dropped', reason: 'workTypeMismatch' });
    expect(storedFacts(id).workTypes).toEqual(['on-site']);
    expect(storedFacts(id).url).toBe(GUEST);
  });

  it('keeps a passed job whose stated work type the settings take, and fills its facts', () => {
    const id = settledAs('passed');
    expect(resubmit(['remote'])).toMatchObject({ status: 'known', id, jobStatus: 'passed' });
    expect(row(id)).toMatchObject({ status: 'passed', reason: null });
    expect(storedFacts(id).workTypes).toEqual(['remote']);
  });

  it('only fills the facts of a pending job, which the classifier reads when it gets to it', () => {
    const id = queued(GUEST);
    expect(resubmit(['on-site'])).toMatchObject({ status: 'known', id, jobStatus: 'pending' });
    expect(row(id)).toMatchObject({ status: 'pending', reason: null });
    expect(storedFacts(id).workTypes).toEqual(['on-site']);
  });

  it('fills the facts of a dropped job and keeps its verdict', () => {
    const id = queued(GUEST);
    claimNextJob();
    completeJob(id, { status: 'dropped', reason: 'no-keywords' });
    expect(resubmit(['on-site'])).toMatchObject({ jobStatus: 'dropped' });
    expect(row(id)).toMatchObject({ status: 'dropped', reason: 'no-keywords' });
    expect(storedFacts(id).workTypes).toEqual(['on-site']);
  });

  it('leaves a job that already states its work types as the first reader read them', () => {
    const id = settledAs('passed', { workTypes: ['hybrid'] });
    const before = row(id);
    expect(resubmit(['on-site'])).toMatchObject({ id, jobStatus: 'passed' });
    expect(row(id)).toEqual(before);
  });

  it('changes nothing for a later reader stating no work type', () => {
    const id = settledAs('passed');
    const before = row(id);
    expect(resubmit([])).toMatchObject({ id, jobStatus: 'passed' });
    expect(resubmit(undefined)).toMatchObject({ id, jobStatus: 'passed' });
    expect(row(id)).toEqual(before);
  });

  it('drops an in-person job outside the allowed places once its work type is known', () => {
    config.workTypes = ['remote', 'hybrid'];
    config.allowedLocations = ['tbilisi'];
    const id = settledAs('passed', { location: 'London Area, United Kingdom' });
    expect(resubmit(['hybrid'])).toMatchObject({ id, jobStatus: 'dropped' });
    expect(row(id)).toMatchObject({ status: 'dropped', reason: 'not-allowed-location' });
    expect(storedFacts(id).workTypes).toEqual(['hybrid']);
  });

  it('leaves a job being classified alone: the worker settles it from the facts it claimed', () => {
    const id = queued(GUEST);
    claimNextJob();
    expect(resubmit(['on-site'])).toMatchObject({ id, jobStatus: 'processing' });
    expect(storedFacts(id).workTypes).toBeUndefined();
  });

  it('fills nothing on a match through the landing page alone, which can be a board another job holds', () => {
    const BOARD = 'https://www.linkedin.com/company/acme/jobs/';
    const id = queued(BOARD, { site: 'www.linkedin.com' });
    claimNextJob();
    completeJob(id, { status: 'passed' });
    expect(resubmit(['on-site'], { resolvedUrl: BOARD })).toMatchObject({
      id,
      jobStatus: 'passed',
    });
    expect(row(id)).toMatchObject({ status: 'passed', reason: null });
    expect(storedFacts(id).workTypes).toBeUndefined();
  });

  it('never screens a status-only entry, which the classifier passes unread', () => {
    const id = settledAs('passed', { skipClassification: true });
    expect(resubmit(['on-site'])).toMatchObject({ id, jobStatus: 'passed' });
    expect(row(id)).toMatchObject({ status: 'passed', reason: null });
  });

  it('judges a geo job as it judges a passed one', () => {
    const kept = settledAs('geo');
    expect(resubmit(['remote'])).toMatchObject({ id: kept, jobStatus: 'geo' });
    expect(row(kept)).toMatchObject({ status: 'geo', reason: 'US only' });
    closeDb();
    openDb(':memory:');
    const dropped = settledAs('geo');
    expect(resubmit(['on-site'])).toMatchObject({ id: dropped, jobStatus: 'dropped' });
    expect(row(dropped)).toMatchObject({ status: 'dropped', reason: 'workTypeMismatch' });
  });
});

describe('the queue', () => {
  it('claims the oldest pending job and moves it to processing in one step', () => {
    const a = queued(A);
    const b = queued(B);
    expect(claimNextJob()?.id).toBe(a);
    expect(row(a)?.status).toBe('processing');
    expect(claimNextJob()?.id).toBe(b);
    expect(claimNextJob()).toBeNull();
  });

  it('puts jobs a dead process was classifying back in line', () => {
    queued(A);
    claimNextJob();
    expect(recoverProcessing()).toBe(1);
    expect(queueCounts()).toEqual({ pending: 1, processing: 0 });
  });

  it('records the verdict, keeping submitted fields the classifier left alone', () => {
    const a = queued(A, { title: 'Listed title', company: 'Acme' });
    completeJob(a, { status: 'dropped', reason: 'no-keywords' }, 7);
    expect(row(a)).toMatchObject({
      status: 'dropped',
      reason: 'no-keywords',
      title: 'Listed title',
      company: 'Acme',
      classified_at: 7,
    });
    completeJob(a, { status: 'geo', reason: 'geo', title: 'Parsed title', locations: ['Brazil'] });
    expect(row(a)).toMatchObject({ status: 'geo', title: 'Parsed title', locations: '["Brazil"]' });
  });

  it('merges a duplicate into the job on record, moving its addresses over', () => {
    const a = queued(A);
    const b = queued(C, { resolvedUrl: 'https://other.test/jobs/final' });
    mergeJob(b, a);
    expect(row(b)).toBeUndefined();
    expect(getJob(a)?.urls.sort()).toEqual([A, C, 'https://other.test/jobs/final'].sort());
    expect(findUrl(C)?.jobId).toBe(a);
  });

  it('records a failure as its own status', () => {
    const a = queued(A);
    failJob(a, 'model exploded', 3);
    expect(row(a)).toMatchObject({ status: 'failed', reason: 'model exploded', classified_at: 3 });
  });
});

describe('what the dashboard reads', () => {
  it('lists newest first, a page at a time, with a cursor for the page after', () => {
    const ids = [A, B, C].map((u) => queued(u));
    const first = listJobs({ limit: 2 });
    expect(first.items.map((j) => j.id)).toEqual([ids[2], ids[1]]);
    expect(first.next).toBe(ids[1]);
    const second = listJobs({ limit: 2, before: first.next! });
    expect(second.items.map((j) => j.id)).toEqual([ids[0]]);
    expect(second.next).toBeNull();
  });

  it('filters by status and searches title, company and URL', () => {
    const a = queued(A, { title: 'Dev A', company: 'Acme' });
    const b = queued(B, { title: 'Dev B' });
    const c = queued(C, { title: 'Dev C' });
    completeJob(a, { status: 'passed' });
    completeJob(b, { status: 'geo', locations: ['Brazil'] });
    failJob(c, 'model exploded');
    const ids = (q: Parameters<typeof listJobs>[0]) => listJobs(q).items.map((j) => j.id);
    expect(ids({ status: ['passed'], limit: 50 })).toEqual([a]);
    expect(ids({ status: ['dropped', 'failed'], limit: 50 })).toEqual([c]);
    expect(ids({ status: ['pending', 'processing'], limit: 50 })).toEqual([]);
    expect(ids({ q: 'acme', limit: 50 })).toEqual([a]);
    expect(ids({ q: 'other.test', limit: 50 })).toEqual([c]);
    expect(ids({ q: '100%', limit: 50 })).toEqual([]);
    expect(getJob(b)).toEqual({
      id: b,
      status: 'geo',
      reason: null,
      site: 'example',
      url: B,
      urls: [B],
      title: 'Dev B',
      company: null,
      posted: null,
      locations: ['Brazil'],
      createdAt: expect.any(Number),
      classifiedAt: expect.any(Number),
      ghost: UNREAD,
    });
    expect(getJob(999)).toBeNull();
  });

  it('limits the list and the counts to jobs created since a moment, under one search', () => {
    const old = queued(A, { title: 'Dev old' }, 10 * DAY);
    const recent = queued(B, { title: 'Dev recent' }, 20 * DAY);
    const other = queued(C, { title: 'Other recent' }, 21 * DAY);
    completeJob(recent, { status: 'passed' });
    const since = 15 * DAY;
    const ids = (q: Parameters<typeof listJobs>[0]) => listJobs(q).items.map((j) => j.id);
    expect(ids({ since, limit: 50 })).toEqual([other, recent]);
    expect(ids({ limit: 50 })).toEqual([other, recent, old]);

    const none = { pending: 0, processing: 0, passed: 0, dropped: 0, geo: 0, failed: 0, ghost: 0 };
    expect(countJobs({})).toEqual({ ...none, pending: 2, passed: 1 });
    expect(countJobs({ since })).toEqual({ ...none, pending: 1, passed: 1 });
    expect(countJobs({ since, q: 'dev' })).toEqual({ ...none, passed: 1 });
  });
});

describe('likely ghosts', () => {
  const ids = (q: Parameters<typeof listJobs>[0]) => listJobs(q).items.map((j) => j.id);
  const STALE = { posted: '3 months ago' };

  it('are listed and counted on their own, whatever their status', () => {
    const passed = queued(A, { ...STALE, title: 'Dev A' });
    queued(B, { title: 'Dev B' });
    const dropped = queued(C, { ...STALE, title: 'Dev C' });
    completeJob(passed, { status: 'passed' });
    completeJob(dropped, { status: 'dropped', reason: 'age>7d' });

    expect(ids({ ghost: true, limit: 50 })).toEqual([dropped, passed]);
    expect(ids({ ghost: true, status: ['passed'], limit: 50 })).toEqual([passed]);
    expect(countJobs({})).toMatchObject({ passed: 1, dropped: 1, pending: 1, ghost: 2 });
    expect(countJobs({ q: 'Dev A' })).toMatchObject({ passed: 1, ghost: 1 });
  });

  it('read as dropped under GHOST_AS_DROPPED, and back, without a row being written', () => {
    const passed = queued(A, STALE);
    const geo = queued(B, STALE);
    const dropped = queued(C, STALE);
    const other = queued(FINAL);
    completeJob(passed, { status: 'passed' });
    completeJob(geo, { status: 'geo', reason: 'geo', locations: ['Brazil'] });
    completeJob(dropped, { status: 'dropped', reason: 'age>7d' });
    completeJob(other, { status: 'passed' });
    const stored = () => getDb().prepare('SELECT * FROM jobs ORDER BY id').all();
    const before = stored();

    config.ghostAsDropped = true;
    expect(getJob(passed)).toMatchObject({ status: 'dropped', reason: 'ghost=stale' });
    expect(getJob(geo)).toMatchObject({ status: 'dropped', reason: 'ghost=stale' });
    expect(getJob(dropped)).toMatchObject({ status: 'dropped', reason: 'age>7d' });
    expect(getJob(other)?.status).toBe('passed');
    expect(ids({ status: ['passed'], limit: 50 })).toEqual([other]);
    expect(ids({ status: ['dropped'], limit: 50 })).toEqual([dropped, geo, passed]);
    expect(countJobs({})).toMatchObject({ passed: 1, geo: 0, dropped: 3, ghost: 3 });
    expect(stored()).toEqual(before);

    config.ghostAsDropped = false;
    expect(getJob(passed)).toMatchObject({ status: 'passed', reason: null });
    expect(getJob(geo)).toMatchObject({ status: 'geo', reason: 'geo' });
    expect(countJobs({})).toMatchObject({ passed: 2, geo: 1, dropped: 1, ghost: 3 });
  });
});

describe('a merge', () => {
  const signalsOf = (id: number) => getJob(id)?.ghost?.signals.map((s) => s.id);

  it('marks the job relisted when its own site lists it again three or more days later', () => {
    const original = queued(A, { title: 'Dev' }, 0);
    const repost = queued(B, { title: 'Dev', posted: 'Reposted 2 hours ago' }, 5 * DAY);
    mergeJob(repost, original);
    expect(getJob(original)?.ghost).toEqual({
      verdict: 'ghost',
      signals: [
        { id: 'reposted', detail: 'Reposted 2 hours ago' },
        { id: 'newUrl', detail: `${B}, 5 days later` },
      ],
    });
  });

  // The page is too thin to read, so one relisting leaves the verdict unknown; two make a ghost.
  it('counts a second relisting, which makes the job a ghost on its own', () => {
    const original = queued(A, { title: 'Dev' }, 0);
    mergeJob(queued(B, { title: 'Dev' }, 4 * DAY), original);
    expect(getJob(original)?.ghost).toEqual({
      verdict: 'unknown',
      signals: [{ id: 'newUrl', detail: `${B}, 4 days later` }],
    });
    mergeJob(queued(FINAL, { title: 'Dev' }, 9 * DAY), original);
    expect(getJob(original)?.ghost).toEqual({
      verdict: 'ghost',
      signals: [{ id: 'newUrl', detail: `${FINAL}, 9 days later`, count: 2 }],
    });
  });

  it('adds nothing for another site, or for the same one within three days', () => {
    const original = queued(A, {}, 0);
    mergeJob(queued(C, { site: 'other' }, 5 * DAY), original);
    mergeJob(queued(B, {}, 2 * DAY), original);
    expect(getJob(original)?.ghost).toEqual(UNREAD);
  });

  // The copy's sibling is the job it merges into: carried over, it would name itself.
  it('leaves the sibling behind', () => {
    const original = queued(A, { title: 'Dev', company: 'Acme', description: BODY }, 0);
    const copy = queued(B, { title: 'Dev', company: 'Acme' }, 5 * DAY);
    expect(signalsOf(copy)).toEqual(['sibling']);
    mergeJob(copy, original);
    expect(signalsOf(original)).toEqual(['newUrl']);
  });
});

describe('the digest', () => {
  const sent = () => vi.mocked(sendNotification).mock.calls[0]?.[0] as SiteResult[];
  const wallSite = { key: 'blocked', name: 'blocked', url: 'https://blocked.test', enabled: true };

  afterEach(() => markFetchIdle());

  it('sends everything passed since the last one, grouped by site', async () => {
    const a = queued(A, { title: 'Dev A' });
    const b = queued(B);
    const c = queued(C, { site: 'other', title: 'Dev C' });
    completeJob(a, { status: 'passed', title: 'Dev A', company: 'Acme' });
    completeJob(b, { status: 'dropped', reason: 'isJob=false' });
    completeJob(c, { status: 'passed' });

    expect(await runDigest(123)).toBe(true);
    expect(sent()).toEqual([
      {
        site: { key: 'example', name: 'example', url: '', enabled: true },
        newEntries: [
          { id: 'example.com:1001', url: A, title: 'Dev A', company: 'Acme', posted: undefined },
        ],
      },
      {
        site: { key: 'other', name: 'other', url: '', enabled: true },
        newEntries: [
          { id: 'other.test:2001', url: C, title: 'Dev C', company: undefined, posted: undefined },
        ],
      },
    ]);
    expect([a, b, c].map((id) => row(id)?.notified_at)).toEqual([123, null, 123]);

    // Nothing new: no second notification.
    expect(await runDigest(456)).toBe(false);
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  // Dropped jobs are never notified, and under the setting a ghost reads as one.
  it('holds a likely ghost back under GHOST_AS_DROPPED, and sends it once that is off', async () => {
    const a = queued(A, { title: 'Dev A', posted: '3 months ago' });
    completeJob(a, { status: 'passed', title: 'Dev A' });

    config.ghostAsDropped = true;
    expect(await runDigest(123)).toBe(false);
    expect(sendNotification).not.toHaveBeenCalled();

    config.ghostAsDropped = false;
    expect(await runDigest(456)).toBe(true);
    expect(row(a)?.notified_at).toBe(456);
  });

  it('waits while jobs are still queued', async () => {
    vi.useFakeTimers();
    try {
      queued(A);
      expect(await runDigest()).toBe(false);
      expect(sendNotification).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('leaves everything unmarked when delivery fails', async () => {
    const a = queued(A);
    completeJob(a, { status: 'passed', title: 'Dev' });
    vi.mocked(sendNotification).mockRejectedValueOnce(new Error('smtp down'));
    await expect(runDigest()).rejects.toThrow('smtp down');
    expect(row(a)?.notified_at).toBeNull();
  });

  it('restarts its quiet window on every call', () => {
    vi.useFakeTimers();
    const debounce = config.notifyDebounceMs;
    try {
      config.notifyDebounceMs = 1000;
      scheduleDigest();
      vi.advanceTimersByTime(600);
      scheduleDigest();
      vi.advanceTimersByTime(600);
      expect(sendNotification).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(1);
    } finally {
      config.notifyDebounceMs = debounce;
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  // The queue drains while one slow site is still being scraped, and the digest
  // used to read that as "the session is over".
  it('waits while a fetch run is in flight, with the queue already empty', async () => {
    const a = queued(A);
    completeJob(a, { status: 'passed', title: 'Dev' });
    expect(queueCounts()).toMatchObject({ pending: 0, processing: 0 });

    markFetchActive(60_000);
    try {
      expect(await runDigest()).toBe(false);
      expect(sendNotification).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
    }

    markFetchIdle();
    expect(await runDigest(123)).toBe(true);
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it('stops waiting on a fetch run that never reported its end', async () => {
    const a = queued(A);
    completeJob(a, { status: 'passed', title: 'Dev' });
    markFetchActive(-1);
    vi.clearAllTimers();

    expect(await runDigest(123)).toBe(true);
  });

  it('reports a blocked site in the same digest as the postings', async () => {
    const a = queued(A);
    completeJob(a, { status: 'passed', title: 'Dev' });
    markFetchIdle([{ site: wallSite, newEntries: [], botBlocked: true }]);
    vi.clearAllTimers();

    expect(await runDigest(123)).toBe(true);
    expect(sent()).toEqual([
      expect.objectContaining({ site: expect.objectContaining({ key: 'example' }) }),
      { site: wallSite, newEntries: [], botBlocked: true },
    ]);
  });

  it('keeps a blocked site for the retry when delivery fails', async () => {
    markFetchIdle([{ site: wallSite, newEntries: [], authRequired: true }]);
    vi.clearAllTimers();
    vi.mocked(sendNotification).mockRejectedValueOnce(new Error('smtp down'));
    await expect(runDigest()).rejects.toThrow('smtp down');

    expect(await runDigest(123)).toBe(true);
    expect(sent()).toEqual([{ site: wallSite, newEntries: [], authRequired: true }]);
  });
});

describe('the list window', () => {
  const NOW = 1_700_000_000_000;
  const DAY = 86_400_000;

  it('starts MAX_AGE_DAYS back when days is unsaid', () => {
    expect(sinceOfDays(undefined, 14, NOW)).toBe(NOW - 14 * DAY);
  });

  it('starts the asked days back', () => {
    expect(sinceOfDays(3, 14, NOW)).toBe(NOW - 3 * DAY);
  });

  it('has no start for 0, all time', () => {
    expect(sinceOfDays(0, 14, NOW)).toBeUndefined();
  });

  it('reads a MAX_AGE_DAYS of 0 as all time too', () => {
    expect(sinceOfDays(undefined, 0, NOW)).toBeUndefined();
  });
});
