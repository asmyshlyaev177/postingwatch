import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ParsedField } from '@postingwatch/core/health/handler-health';
import type { JobFacts } from '@postingwatch/core/types';
import type { SiteHandler } from '#src/handlers/types.js';

let dataDir: string;

vi.mock('@postingwatch/core/config', () => ({
  config: {
    get dataDir() {
      return dataDir;
    },
    relevanceMinChars: 800,
  },
}));

const fmt = await import('@postingwatch/core/log-formats');
const { PARSED_FIELDS, driftedHandlers, loadHandlerHealth } =
  await import('@postingwatch/core/health/handler-health');
const { pageParseOf, recordParses } = await import('#src/handler-health.js');
const { genericHandler } = await import('#src/handlers/generic.js');
const { findworkHandler } = await import('#src/handlers/findwork.js');
const { watchedFields } = await import('#src/handler-health.js');

type PageParse = Parameters<typeof recordParses>[0][number];

/** Registered handlers that answer for every field. */
const watching = (...names: string[]) => new Map(names.map((name) => [name, PARSED_FIELDS]));
const KNOWN = watching('lever', 'ashby');
const RUN_1 = new Date('2026-10-03T08:00:00.000Z');
const RUN_2 = new Date('2026-10-03T10:00:00.000Z');
const RUN_3 = new Date('2026-10-03T12:00:00.000Z');
const RUN_4 = new Date('2026-10-03T14:00:00.000Z');

/** A Lever page that found or missed `field`, which Lever declares or not. */
const page = (field: ParsedField, isFound: boolean, required = true): PageParse => ({
  handler: 'lever',
  found: isFound ? [field] : [],
  missed: isFound ? [] : [field],
  required: required ? [field] : [],
});
const misses = (n: number, field: ParsedField = 'company', required = true): PageParse[] =>
  Array.from({ length: n }, () => page(field, false, required));
const hits = (n: number, field: ParsedField = 'company', required = true): PageParse[] =>
  Array.from({ length: n }, () => page(field, true, required));

let events: Array<{ event: string; fields: Record<string, unknown> }>;
const logged = (event: string) => events.filter((e) => e.event === event).map((e) => e.fields);

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-handler-health-'));
  events = [];
  fmt.setLogEvent((event, fields) => events.push({ event, fields }));
});
afterEach(() => {
  fmt.setLogEvent(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('recordParses', () => {
  it('flags a required field missing from 8 pages over 2 runs, logging it once', () => {
    recordParses(misses(4), KNOWN, RUN_1);
    expect(driftedHandlers(loadHandlerHealth())).toEqual([]);

    recordParses(misses(4), KNOWN, RUN_2);
    expect(driftedHandlers(loadHandlerHealth())).toEqual([
      {
        handler: 'lever',
        fields: [
          {
            field: 'company',
            required: true,
            missed: 8,
            missedRuns: 2,
            since: RUN_1.toISOString(),
            hitRate: null,
          },
        ],
      },
    ]);
    recordParses(misses(3), KNOWN, RUN_3);

    expect(logged('handlerDriftFlagged')).toEqual([
      { handler: 'lever', field: 'company', missed: 8, missedRuns: 2, hitRate: null },
    ]);
  });

  it('clears the flag on the next page that has the field, and logs that', () => {
    recordParses(misses(4), KNOWN, RUN_1);
    recordParses(misses(4), KNOWN, RUN_2);
    recordParses([...misses(2), ...hits(1)], KNOWN, RUN_3);

    expect(driftedHandlers(loadHandlerHealth())).toEqual([]);
    expect(logged('handlerDriftCleared')).toEqual([{ handler: 'lever', field: 'company' }]);
    expect(loadHandlerHealth().lever.company).toMatchObject({
      missed: 0,
      lastFoundAt: RUN_3.toISOString(),
    });
  });

  it('never flags one run, however many pages it missed', () => {
    recordParses(misses(40), KNOWN, RUN_1);
    expect(driftedHandlers(loadHandlerHealth())).toEqual([]);
  });

  it('carries only the pages after a run’s last hit into the next run’s streak', () => {
    recordParses([...misses(6), ...hits(1), ...misses(3)], KNOWN, RUN_1);
    recordParses(misses(4), KNOWN, RUN_2);
    expect(driftedHandlers(loadHandlerHealth())).toEqual([]);

    recordParses(misses(1), KNOWN, RUN_3);
    expect(driftedHandlers(loadHandlerHealth())[0].fields[0]).toMatchObject({
      missed: 8,
      missedRuns: 3,
    });
  });

  it('never judges an optional field the handler has not found yet', () => {
    recordParses(misses(30, 'location', false), KNOWN, RUN_1);
    recordParses(misses(30, 'location', false), KNOWN, RUN_2);
    expect(driftedHandlers(loadHandlerHealth())).toEqual([]);
  });

  it('flags an optional field at the streak its own hit rate makes a 1-in-10,000 chance', () => {
    // Found on every other page: at 50%, 14 misses in a row.
    const everyOther = misses(10, 'location', false).flatMap((miss) => [
      miss,
      page('location', true, false),
    ]);
    recordParses(everyOther, KNOWN, RUN_1);
    recordParses(misses(7, 'location', false), KNOWN, RUN_2);
    recordParses(misses(6, 'location', false), KNOWN, RUN_3);
    expect(driftedHandlers(loadHandlerHealth())).toEqual([]);

    recordParses(misses(1, 'location', false), KNOWN, RUN_4);
    expect(driftedHandlers(loadHandlerHealth())[0].fields[0]).toMatchObject({
      field: 'location',
      required: false,
      missed: 14,
      missedRuns: 3,
      hitRate: 0.5,
    });
  });

  it('weighs recent pages most past 500, so the hit rate follows the board', () => {
    recordParses(hits(500, 'location', false), KNOWN, RUN_1);
    recordParses([...misses(499, 'location', false), ...hits(1, 'location', false)], KNOWN, RUN_2);

    expect(loadHandlerHealth().lever.location).toMatchObject({ pages: 500, found: 251 });
  });

  it('follows the handler’s declaration, so a field dropped from it turns optional', () => {
    recordParses(misses(1), KNOWN, RUN_1);
    expect(loadHandlerHealth().lever.company?.required).toBe(true);

    recordParses(misses(1, 'company', false), KNOWN, RUN_2);
    expect(loadHandlerHealth().lever.company?.required).toBeUndefined();
  });

  it('keeps each listing’s own record, so another source’s mix of postings is not read as drift', () => {
    // Indeed, 2026-10-11: its remote search had a work type on 77% of pages, while the
    // onsite postings the Google sweep found there have none, and flagged it after 10.
    const viaGoogle = (p: PageParse): PageParse => ({ ...p, listedBy: 'google' });
    recordParses(hits(30, 'workType', false), KNOWN, RUN_1);
    recordParses(misses(10, 'workType', false).map(viaGoogle), KNOWN, RUN_2);
    recordParses(misses(10, 'workType', false).map(viaGoogle), KNOWN, RUN_3);

    expect(driftedHandlers(loadHandlerHealth())).toEqual([]);
    expect(Object.keys(loadHandlerHealth()).sort()).toEqual(['lever', 'lever via google']);
  });

  it('drops the records of a handler the registry no longer holds, as page or listing', () => {
    const before = watching('lever', 'ashby', 'google', 'workable');
    recordParses(
      [
        { ...page('company', true), handler: 'ashby' },
        { ...page('company', true), handler: 'ashby', listedBy: 'google' },
        { ...page('company', true), listedBy: 'google' },
        { ...page('company', true), listedBy: 'workable' },
      ],
      before,
      RUN_1,
    );
    expect(Object.keys(loadHandlerHealth())).toHaveLength(4);

    recordParses(hits(1), watching('lever', 'google'), RUN_2);

    expect(Object.keys(loadHandlerHealth()).sort()).toEqual(['lever', 'lever via google']);
  });

  it('drops the record of a field the handler stopped watching, so its flag goes too', () => {
    recordParses(hits(30, 'posted', false), KNOWN, RUN_1);
    recordParses(misses(15, 'posted', false), KNOWN, RUN_2);
    recordParses(misses(15, 'posted', false), KNOWN, RUN_3);
    expect(driftedHandlers(loadHandlerHealth())).toHaveLength(1);

    const withoutPosted = PARSED_FIELDS.filter((f) => f !== 'posted');
    recordParses(hits(1), new Map([['lever', withoutPosted]]), RUN_4);

    expect(driftedHandlers(loadHandlerHealth())).toEqual([]);
    expect(loadHandlerHealth().lever).not.toHaveProperty('posted');
  });
});

describe('pageParseOf', () => {
  const TEXT = 'Frontend engineer, React and TypeScript. '.repeat(30);
  const DESCRIPTION = 'Build dashboards in React. '.repeat(10);
  const facts = (over: Partial<JobFacts> = {}): JobFacts => ({
    url: 'https://jobs.lever.co/acme/1',
    site: 'www.google.com',
    text: TEXT,
    company: 'Acme',
    posted: '2026-10-01',
    description: DESCRIPTION,
    ...over,
  });
  const board: SiteHandler = {
    name: 'board',
    requiredFields: ['company', 'description'],
    parseDetailPage: () => ({}),
    parseLocation: () => null,
  };

  it('reads the fields the handler’s own hooks answer for', () => {
    expect(pageParseOf(board, facts())).toEqual({
      handler: 'board',
      found: ['company', 'posted', 'description'],
      missed: ['location'],
      required: ['company', 'description'],
    });
  });

  it('leaves out the fields the handler does not watch', () => {
    const dateless: SiteHandler = { ...board, unwatchedFields: ['posted'] };
    expect(pageParseOf(dateless, facts({ posted: undefined }))).toMatchObject({
      found: ['company', 'description'],
      missed: ['location'],
    });
  });

  it('names the listing that found the page when it is another handler’s', () => {
    const google: SiteHandler = { name: 'google' };
    expect(pageParseOf(board, facts(), google)?.listedBy).toBe('google');
    expect(pageParseOf(board, facts(), board)).not.toHaveProperty('listedBy');
  });

  it('counts a description under the classifier’s 200-character floor as missing', () => {
    expect(pageParseOf(board, facts({ description: 'Apply now.' }))?.missed).toContain(
      'description',
    );
  });

  it('skips walls, shells and the generic handler, whose misses no one markup explains', () => {
    expect(pageParseOf(board, facts({ botWall: 'challenge' }))).toBeNull();
    expect(
      pageParseOf(board, facts({ text: 'Sign in to continue', description: undefined })),
    ).toBeNull();
    expect(pageParseOf(genericHandler, facts())).toBeNull();
  });

  it('reads a short posting with a parsed description as loaded, so its fields count', () => {
    expect(pageParseOf(board, facts({ text: DESCRIPTION }))?.found).toContain('description');
  });
});

describe('findwork', () => {
  const posting = (location?: string): JobFacts => ({
    url: 'https://findwork.dev/Ab12Cd3/frontend-engineer',
    site: 'findwork.dev',
    text: 'Frontend engineer, React and TypeScript. '.repeat(30),
    company: 'Acme',
    posted: '2026-11-20',
    description: 'Build dashboards in React. '.repeat(10),
    ...(location ? { location } : {}),
  });
  const record = (pages: JobFacts[], at: Date) =>
    recordParses(
      pages.flatMap((facts) => pageParseOf(findworkHandler, facts) ?? []),
      new Map([[findworkHandler.name, watchedFields(findworkHandler)]]),
      at,
    );

  // Seen 2026-11-15 to 11-24: 44 WeWorkRemotely copies in a row after the month's HN burst.
  it('flags nothing over the postings it copies from boards that show no location', () => {
    record(
      Array.from({ length: 30 }, () => posting('Berlin, Germany')),
      RUN_1,
    );
    record(
      Array.from({ length: 25 }, () => posting()),
      RUN_2,
    );
    record(
      Array.from({ length: 25 }, () => posting()),
      RUN_3,
    );

    expect(driftedHandlers(loadHandlerHealth())).toEqual([]);
  });
});
