import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { workdayHandler, postedDaysAgo } from '#src/handlers/workday.js';
import type { ExtractContext } from '#src/handlers/types.js';
import { interactiveExtractOf } from '#src/handlers/types.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Only `evaluate` is used; the rest of the context is never touched.
const ctxReturning = (value: unknown): ExtractContext =>
  ({ evaluate: vi.fn(async () => value) }) as unknown as ExtractContext;

describe('workdayHandler.parseDetailPage', () => {
  // Real /en-US/<site>/job/... HTML, saved 2026-09-04. Workday server-renders a
  // full JobPosting JSON-LD block, so nothing here depends on hydration.
  const parsed = workdayHandler.parseDetailPage!(fixture('workday-detail.html'));

  it('reads title and ISO date straight from JSON-LD', () => {
    expect(parsed.title).toBe('Security Software Engineer, Vulnerability Operations');
    expect(parsed.date).toBe('2026-09-02');
  });

  it('strips the cost-centre code Workday prefixes to the legal entity', () => {
    // hiringOrganization.name is "2100 Indigo Cove" in the source document.
    expect(parsed.company).toBe('Indigo Cove');
  });

  it('extracts the description body', () => {
    expect(parsed.description).toContain('Vulnerability Operations');
    expect(parsed.description!.length).toBeGreaterThan(200);
  });

  it('keeps company names that legitimately start with digits', () => {
    const html = `<html><head><script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Engineer',
      datePosted: '2026-01-01',
      description: 'x'.repeat(60),
      hiringOrganization: { '@type': 'Organization', name: '23andMe' },
    })}</script></head><body></body></html>`;
    expect(workdayHandler.parseDetailPage!(html).company).toBe('23andMe');
  });
});

/**
 * Runs the real in-page expression the handler sends to ctx.evaluate, against a
 * stubbed page, so the keyword gate is exercised rather than mocked away.
 */
type Posting = { title: string; externalPath: string; postedOn?: string };

const STOP_WORDS = ['Angular'];
const MAX_AGE_DAYS = 3;

/**
 * The handler reads config at call time, so the gate is tested against fixed
 * keywords rather than whatever the settings happen to hold.
 */
async function handlerWithConfig() {
  vi.resetModules();
  vi.doMock('@postingwatch/core/config', () => ({
    config: { keywords: [], stopWords: STOP_WORDS, maxAgeDays: MAX_AGE_DAYS, dataDir: '/tmp' },
  }));
  return (await import('#src/handlers/workday.js')).workdayHandler;
}

/** The stub serves `postings` in the given order, newest-first as Workday does. */
async function runInPage(postings: Posting[]) {
  const calls: Array<{ searchText: string; offset: number }> = [];
  const ctx = {
    evaluate: async (expression: string) => {
      const location = {
        pathname: '/en-US/IndigoCoveExternalCareerSite',
        hostname: 'nvidia.wd5.myworkdayjobs.com',
        origin: 'https://indigo-cove.wd5.myworkdayjobs.com',
        search: '',
      };
      const fetch = async (_url: string, init: { body: string }) => {
        const { offset, limit, searchText } = JSON.parse(init.body);
        calls.push({ searchText, offset });
        return {
          ok: true,
          json: async () => ({
            total: postings.length,
            jobPostings: postings.slice(offset, offset + limit),
          }),
        };
      };
      const run = new Function('location', 'fetch', `return ${expression}`);
      return run(location, fetch);
    },
  } as unknown as ExtractContext;
  const handler = await handlerWithConfig();
  return { urls: await interactiveExtractOf(handler)!(ctx), calls };
}

describe('workdayHandler recency scan', () => {
  const posting = (title: string, id: string, postedOn: string) => ({
    title,
    externalPath: `/job/US/${id}`,
    postedOn,
  });
  const url = (id: string) =>
    `https://indigo-cove.wd5.myworkdayjobs.com/en-US/IndigoCoveExternalCareerSite/job/US/${id}`;

  it('takes postings inside the age window and drops older ones', async () => {
    const { urls } = await runInPage([
      posting('Software Engineer', 'A', 'Posted Today'),
      posting('Web Developer', 'B', 'Posted 2 Days Ago'),
      posting('Systems Engineer', 'C', 'Posted 9 Days Ago'),
      posting('Data Engineer', 'D', 'Posted 30+ Days Ago'),
    ]);
    expect(urls).toEqual([url('A'), url('B')]);
  });

  it('searches with an empty term, the only date-ordered query', async () => {
    const { calls } = await runInPage([posting('Software Engineer', 'A', 'Posted Today')]);
    expect(calls.every((c) => c.searchText === '')).toBe(true);
  });

  it('stops paging once consecutive pages are all stale', async () => {
    // 20 fresh, then 80 stale: the scan should stop well before the end.
    const postings = [
      ...Array.from({ length: 20 }, (_, i) => posting(`Engineer ${i}`, `N${i}`, 'Posted Today')),
      ...Array.from({ length: 80 }, (_, i) =>
        posting(`Engineer old ${i}`, `O${i}`, 'Posted 20 Days Ago'),
      ),
    ];
    const { urls, calls } = await runInPage(postings);
    expect(urls).toHaveLength(20);
    expect(calls.length).toBeLessThan(5);
  });

  it('rejects a stop word at a word boundary only', async () => {
    const { urls } = await runInPage([
      posting('Angular Developer', 'A', 'Posted Today'),
      posting('AngularJS Developer', 'B', 'Posted Today'),
      posting('Triangular Systems Analyst', 'C', 'Posted Today'),
    ]);
    expect(urls).toEqual([url('C')]);
  });

  it('keeps newest first when the page order is not date-sorted', async () => {
    const { urls } = await runInPage([
      posting('Fullstack Engineer', 'OLD', 'Posted 3 Days Ago'),
      posting('Software Engineer', 'NEW', 'Posted Today'),
      posting('Platform Engineer', 'YDAY', 'Posted Yesterday'),
    ]);
    expect(urls).toEqual([url('NEW'), url('YDAY'), url('OLD')]);
  });
});

describe('postedDaysAgo', () => {
  it.each([
    ['Posted Today', 0],
    ['Posted Yesterday', 1],
    ['Posted 12 Days Ago', 12],
    ['Posted 30+ Days Ago', 30],
    ['Posted 2 Weeks Ago', 14],
    ['Posted 2 Months Ago', 60],
  ])('parses %s as %i days', (text, days) => {
    expect(postedDaysAgo(text)).toBe(days);
  });

  it('sorts an unrecognised string last', () => {
    expect(postedDaysAgo('')).toBe(Number.MAX_SAFE_INTEGER);
  });
});

describe('workdayHandler.interactiveExtract', () => {
  it('returns the URLs the in-page CXS fetch collected', async () => {
    const hits = [
      {
        url: 'https://indigo-cove.wd5.myworkdayjobs.com/en-US/Site/job/US-CA/Engineer_JR1',
        postedOn: 'Posted Today',
      },
      {
        url: 'https://indigo-cove.wd5.myworkdayjobs.com/en-US/Site/job/US-TX/Engineer_JR2',
        postedOn: 'Posted Yesterday',
      },
    ];
    expect(await interactiveExtractOf(workdayHandler)!(ctxReturning(JSON.stringify(hits)))).toEqual(
      hits.map((h) => h.url),
    );
  });

  it('drops a malformed entry instead of throwing', async () => {
    const raw = JSON.stringify([{ postedOn: 'Posted Today' }, { url: 'https://x/job/JR1' }, null]);
    expect(await interactiveExtractOf(workdayHandler)!(ctxReturning(raw))).toEqual([
      'https://x/job/JR1',
    ]);
  });

  it('returns empty for a tenant whose API returned nothing', async () => {
    expect(await interactiveExtractOf(workdayHandler)!(ctxReturning('[]'))).toEqual([]);
  });

  it('survives a non-JSON evaluate result rather than throwing', async () => {
    expect(await interactiveExtractOf(workdayHandler)!(ctxReturning('undefined'))).toEqual([]);
  });
});

describe('workdayHandler.parseWorkTypes (the "remote type" field)', () => {
  const field = (value: string) =>
    '<div data-automation-id="remoteType"><div aria-hidden="true"><span></span></div>' +
    `<dl><dt>remote type</dt><dd>${value}</dd></dl></div>`;

  it.each([
    ['Hybrid', 'hybrid'],
    ['Remote', 'remote'],
    ['On-site', 'on-site'],
  ])('reads %s', (value, workType) => {
    expect(workdayHandler.parseWorkTypes!(field(value))).toEqual([workType]);
  });

  it('is unknown where the employer set no remote type', () => {
    expect(
      workdayHandler.parseWorkTypes!('<dl><dt>locations</dt><dd>US - GA - Atlanta</dd></dl>'),
    ).toEqual([]);
  });
});
