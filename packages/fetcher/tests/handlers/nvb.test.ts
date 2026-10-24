import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { getHandler } from '#src/handlers/index.js';
import { nvbHandler } from '#src/handlers/nvb.js';
import { DETAIL_SOURCE, LIST_SOURCE } from '#src/handlers/types.js';
import type { DetailSource, ListSource } from '#src/handlers/types.js';

// Four records of the board's search API (2026-10-24, scrubbed): one per "Werkplek" value
// (Werken op afstand, Hybride, Werken op locatie) and one without, whose description is double-escaped.
const FIXTURE = fs.readFileSync(
  path.join(import.meta.dirname, '../fixtures/nvb-search.json'),
  'utf8',
);
interface Job {
  id: string;
  title: string;
  startDate: string;
  workingPlace: string | null;
  company: { name: string };
  workLocation: { city: string; province: string; country: { name: string } };
  _links: { detail: { href: string } };
}
const jobs = (JSON.parse(FIXTURE) as { _embedded: { jobs: Job[] } })._embedded.jobs;

const SITE = 'https://www.nationalevacaturebank.nl';
const FRONTEND_LINE = `${SITE}/vacature/zoeken?query=frontend&sort=date`;
const API_JOBS =
  'https://api.nationalevacaturebank.nl/api/jobs/v3/sites/nationalevacaturebank.nl/jobs';

const feed = nvbHandler.listSource as Extract<ListSource, { kind: typeof LIST_SOURCE.feed }>;
const cache = nvbHandler.detailSource as Extract<
  DetailSource,
  { kind: typeof DETAIL_SOURCE.cached }
>;

const answer = (body: string, status = 200) =>
  vi.fn(async (_url: string, _init?: RequestInit) => new Response(body, { status }));

const askedUrl = async (line: string): Promise<URL> => {
  const fetchStub = answer(FIXTURE);
  vi.stubGlobal('fetch', fetchStub);
  await feed.fetchLinks(line);
  return new URL(fetchStub.mock.calls[0][0]);
};

const postingUrl = (job: Job) => new URL(job._links.detail.href).href;

afterEach(() => vi.unstubAllGlobals());

describe('nvb, read through the board search API', () => {
  it('owns the search line and the posting pages, and not a link carrying the host', () => {
    expect(getHandler(FRONTEND_LINE).name).toBe('nvb');
    expect(getHandler(postingUrl(jobs[0])).name).toBe('nvb');
    expect(getHandler(`https://example.com/?u=${encodeURIComponent(FRONTEND_LINE)}`).name).not.toBe(
      'nvb',
    );
  });

  it('asks the API for the newest 100 postings of the keyword, as JSON', async () => {
    const fetchStub = answer(FIXTURE);
    vi.stubGlobal('fetch', fetchStub);
    await feed.fetchLinks(FRONTEND_LINE);
    const [url, init] = fetchStub.mock.calls[0];
    const asked = new URL(url);
    expect(`${asked.origin}${asked.pathname}`).toBe(API_JOBS);
    expect(asked.searchParams.get('query')).toBe('frontend');
    expect(asked.searchParams.get('sort')).toBe('date');
    expect(asked.searchParams.get('limit')).toBe('100');
    expect(new Headers(init?.headers).get('accept')).toBe('application/json');
  });

  it('turns the site filters into the API filter list, one name per filter', async () => {
    const line =
      `${FRONTEND_LINE}&filters[workingPlace][]=Werken%20op%20afstand` +
      '&filters[workingPlace][]=Hybride&filters[contractType][]=Vast';
    const asked = await askedUrl(line);
    expect(asked.searchParams.get('filters')).toBe(
      'workingPlace:Werken op afstand,Hybride contractType:Vast',
    );
  });

  it('refuses a parameter it cannot pass on, rather than widen the search', async () => {
    const fetchStub = answer(FIXTURE);
    vi.stubGlobal('fetch', fetchStub);
    await expect(feed.fetchLinks(`${FRONTEND_LINE}&postedWithin=3`)).rejects.toThrow(
      /postedWithin/,
    );
    await expect(feed.fetchLinks(`${SITE}/vacatures/branche/ict`)).rejects.toThrow();
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('lists each record as its posting page on the site', async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    const links = await feed.fetchLinks(FRONTEND_LINE);
    expect(links).toEqual(jobs.map(postingUrl));
    for (const link of links)
      expect(link).toMatch(
        /^https:\/\/www\.nationalevacaturebank\.nl\/vacature\/[0-9a-f-]{36}\/[^/?]+$/,
      );
  });

  it('fails the line when the API answers an error', async () => {
    vi.stubGlobal('fetch', answer('', 503));
    await expect(feed.fetchLinks(FRONTEND_LINE)).rejects.toThrow(/503/);
  });

  it('hands over title, employer, publication date and place from the record', async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    await feed.fetchLinks(FRONTEND_LINE);
    for (const job of jobs) {
      const posting = await cache.read(postingUrl(job));
      const place = job.workLocation;
      expect(posting?.title).toBe(job.title);
      expect(posting?.company).toBe(job.company.name);
      expect(posting?.posted).toBe(job.startDate);
      expect(posting?.location).toBe(`${place.city}, ${place.province}, ${place.country.name}`);
      expect(posting?.text).toContain(job.title);
    }
  });

  it('reads no work type: the Werkplek field contradicted the posting text on 3 of 10 postings', async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    await feed.fetchLinks(FRONTEND_LINE);
    const stated = jobs.filter((job) => job.workingPlace !== null);
    expect(stated.length).toBeGreaterThan(0);
    for (const job of stated)
      expect((await cache.read(postingUrl(job)))?.workTypes).toBeUndefined();
  });

  it('decodes a description the API escaped twice, keeping its lists', async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    await feed.fetchLinks(FRONTEND_LINE);
    const descriptions = await Promise.all(
      jobs.map(async (job) => (await cache.read(postingUrl(job)))?.description ?? ''),
    );
    for (const description of descriptions) {
      expect(description.length).toBeGreaterThan(500);
      expect(description).not.toMatch(/&(?:amp|euml|eacute|iuml);/);
    }
    expect(descriptions.join('\n')).toMatch(/ë/);
    expect(descriptions.some((d) => /^[-*] /m.test(d))).toBe(true);
  });

  it('knows nothing of a posting the list did not carry', async () => {
    vi.stubGlobal('fetch', answer(FIXTURE));
    await feed.fetchLinks(FRONTEND_LINE);
    expect(await cache.read(`${SITE}/vacature/00000000-0000-4000-8000-000000000000/x`)).toBeNull();
  });
});
