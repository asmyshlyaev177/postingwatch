import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { getHandler } from '#src/handlers/index.js';
import { platsbankenHandler } from '#src/handlers/platsbanken.js';
import { DETAIL_SOURCE, LIST_SOURCE } from '#src/handlers/types.js';
import type { DetailSource, ListSource, CachedPosting } from '#src/handlers/types.js';
import type { ParsedField } from '@postingwatch/core/health/handler-health';

// Four hits of a live JobTech search (2026-10-24), one per workplace model plus one without.
const FIXTURE = fs.readFileSync(
  path.join(import.meta.dirname, '../fixtures/platsbanken-search.json'),
  'utf8',
);
const hits = (JSON.parse(FIXTURE) as { hits: Array<{ id: string }> }).hits;
const postingUrl = (id: string) => `https://arbetsformedlingen.se/platsbanken/annonser/${id}`;

const FRONTEND_LINE =
  'https://jobsearch.api.jobtechdev.se/search?q=Frontend&published-after=4320&sort=pubdate-desc&limit=100';
const FULLSTACK_LINE =
  'https://jobsearch.api.jobtechdev.se/search?q=Fullstack&published-after=4320&sort=pubdate-desc&limit=100';

const feed = platsbankenHandler.listSource as Extract<
  ListSource,
  { kind: typeof LIST_SOURCE.feed }
>;
const cache = platsbankenHandler.detailSource as Extract<
  DetailSource,
  { kind: typeof DETAIL_SOURCE.cached }
>;

const FACT_OF = {
  company: 'company',
  posted: 'posted',
  description: 'description',
  workType: 'workTypes',
  location: 'location',
} as const satisfies Record<ParsedField, keyof CachedPosting>;

const answer = (body: string, status = 200) =>
  vi.fn(async (_url: string, _init?: RequestInit) => new Response(body, { status }));

const withHits = (list: unknown[]) => JSON.stringify({ total: { value: list.length }, hits: list });

afterEach(() => vi.unstubAllGlobals());

describe('platsbanken, read through the JobTech search API', () => {
  it('is the handler for the API search line, and not for the posting page', () => {
    expect(getHandler(FRONTEND_LINE).name).toBe('platsbanken');
    expect(getHandler(postingUrl(hits[0].id)).name).not.toBe('platsbanken');
  });

  it('asks the API the job-site line as written, for JSON', async () => {
    const fetchStub = answer(FIXTURE);
    vi.stubGlobal('fetch', fetchStub);
    await feed.fetchLinks(FRONTEND_LINE);
    const [url, init] = fetchStub.mock.calls[0];
    expect(url).toBe(FRONTEND_LINE);
    expect(new Headers(init?.headers).get('accept')).toBe('application/json');
  });

  it("lists each hit as its public posting page, in the API's order", async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    expect(await feed.fetchLinks(FRONTEND_LINE)).toEqual(hits.map((h) => postingUrl(h.id)));
  });

  it('answers a listed posting from the search payload', async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    await feed.fetchLinks(FRONTEND_LINE);
    const posting = await cache.read(postingUrl('31638565'));
    expect(posting).toMatchObject({
      title: 'Frontend Engineer',
      company: 'Slate Bison AB',
      posted: '2026-10-23T14:54:29',
      location: 'Malmö, Skåne län, Sverige',
    });
    expect(posting?.workTypes).toBeUndefined();
  });

  it('keeps the description in paragraphs and its lists as items', async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    await feed.fetchLinks(FRONTEND_LINE);
    const description = (await cache.read(postingUrl('31638565')))?.description ?? '';
    expect(description).toContain('\n\n**Job Description** A global retail organisation');
    expect(description).toMatch(/^\s*[-*]\s+TypeScript and React\.$/m);
  });

  it('puts the hours and the contract in the text the classifier reads', async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    await feed.fetchLinks(FRONTEND_LINE);
    const text = (await cache.read(postingUrl('31638565')))?.text ?? '';
    const [header] = text.split('\n');
    expect(header).toContain('Frontend Engineer');
    expect(header).toContain('Slate Bison AB');
    expect(header).toContain('Heltid');
    expect(header).toContain('Vanlig anställning');
    expect(text).toContain('TypeScript and React.');
  });

  it.each([
    ['31579915', ['remote']],
    ['31557591', ['hybrid']],
    ['31640190', ['on-site']],
  ])("reads posting %s's work type off its workplace model", async (id, workTypes) => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    await feed.fetchLinks(FRONTEND_LINE);
    expect((await cache.read(postingUrl(id)))?.workTypes).toEqual(workTypes);
  });

  it('names only the country when the posting names no town', async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    await feed.fetchLinks(FRONTEND_LINE);
    expect((await cache.read(postingUrl('31579915')))?.location).toBe('Sverige');
  });

  // registry.test.ts reads required fields off saved HTML; a cached source has none to read.
  it('carries every field it requires on every listed posting', async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    const urls = await feed.fetchLinks(FRONTEND_LINE);
    for (const url of urls) {
      const posting = await cache.read(url);
      for (const field of platsbankenHandler.requiredFields ?? []) {
        expect(posting?.[FACT_OF[field]], `${url} ${field}`).toBeTruthy();
      }
    }
  });

  it('answers null for a URL no search listed', async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    await feed.fetchLinks(FRONTEND_LINE);
    expect(await cache.read(postingUrl('1'))).toBeNull();
  });

  it("keeps one line's postings readable while another line is fetched", async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    await feed.fetchLinks(FRONTEND_LINE);
    vi.stubGlobal('fetch', answer(withHits([])));
    await feed.fetchLinks(FULLSTACK_LINE);
    expect(await cache.read(postingUrl(hits[0].id))).not.toBeNull();
  });

  it('forgets what a line no longer lists once that line is fetched again', async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    await feed.fetchLinks(FRONTEND_LINE);
    vi.stubGlobal('fetch', answer(withHits(hits.slice(1))));
    await feed.fetchLinks(FRONTEND_LINE);
    expect(await cache.read(postingUrl(hits[0].id))).toBeNull();
    expect(await cache.read(postingUrl(hits[1].id))).not.toBeNull();
  });

  it('skips a hit with no id and keeps the rest', async () => {
    vi.stubGlobal('fetch', answer(withHits([{ headline: 'No id' }, ...hits.slice(0, 1)])));
    expect(await feed.fetchLinks(FRONTEND_LINE)).toEqual([postingUrl(hits[0].id)]);
  });

  // A refusal must read as a failed site, not as a quiet feed with nothing new.
  it.each([429, 500])('fails the line when the API answers %i', async (status) => {
    vi.stubGlobal('fetch', answer('{}', status));
    await expect(feed.fetchLinks(FRONTEND_LINE)).rejects.toThrow(String(status));
  });

  it('fails the line when the answer carries no hit list', async () => {
    vi.stubGlobal('fetch', answer('{"message":"bad query"}'));
    await expect(feed.fetchLinks(FRONTEND_LINE)).rejects.toThrow();
  });
});
