import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { getHandler } from '#src/handlers/index.js';
import { getinitHandler } from '#src/handlers/getinit.js';
import { DETAIL_SOURCE, LIST_SOURCE, type ListSource } from '#src/handlers/types.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 by plain HTTPS and scrubbed, so names and ids are mocks. The search payload is
// the first four results of the "Webentwicklung" + "Home-Office" search; the postings are a premium
// ad listing four offices and a basic one listing "bundesweit" beside its city.
const SEARCH_JSON = fixture('getinit-search.json');
const POSTING = fixture('getinit-detail.html');
const BASIC_POSTING = fixture('getinit-detail-basic.html');
const LINE = 'https://www.get-in-it.de/jobsuche?thematicPriority=5&homeOffice=1';
const POSTING_URL = 'https://www.get-in-it.de/jobsuche/p007989';

const feed = getinitHandler.listSource as Extract<ListSource, { kind: typeof LIST_SOURCE.feed }>;

const answer = (body: string, status = 200) =>
  vi.fn(async (_url: string, _init?: RequestInit) => new Response(body, { status }));

afterEach(() => vi.unstubAllGlobals());

describe('the get in IT registry entry', () => {
  it('takes the search and the postings on its own host', () => {
    for (const url of [LINE, POSTING_URL, 'https://get-in-it.de/jobsuche/p007989']) {
      expect(getHandler(url), url).toBe(getinitHandler);
    }
  });

  it('leaves other sites that carry a get in IT link to the generic handler', () => {
    for (const url of [
      'https://example.com/redirect?to=https://www.get-in-it.de/jobsuche',
      'https://www.not-get-in-it.de/jobsuche',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });

  it('lists through the search API and reads each posting over plain HTTPS', () => {
    expect(getinitHandler.listSource?.kind).toBe(LIST_SOURCE.feed);
    expect(getinitHandler.detailSource?.kind).toBe(DETAIL_SOURCE.http);
  });
});

describe('the get in IT search feed', () => {
  it("asks the board's search API the line's filters as an XHR, for every result at once", async () => {
    const fetchStub = answer(SEARCH_JSON);
    vi.stubGlobal('fetch', fetchStub);
    await feed.fetchLinks(LINE);
    const [url, init] = fetchStub.mock.calls[0];
    const asked = new URL(url);
    expect(`${asked.origin}${asked.pathname}`).toBe(
      'https://www.get-in-it.de/api/v2/open/job/search',
    );
    expect(asked.searchParams.getAll('filter[thematic_priority][]')).toEqual(['5']);
    expect(asked.searchParams.getAll('filter[homeOffice][]')).toEqual(['1']);
    expect(asked.searchParams.get('start')).toBe('0');
    expect(Number(asked.searchParams.get('limit'))).toBeGreaterThanOrEqual(3475);
    expect(new Headers(init?.headers).get('x-requested-with')).toBe('XMLHttpRequest');
  });

  it('passes every value of a repeated filter', async () => {
    const fetchStub = answer(SEARCH_JSON);
    vi.stubGlobal('fetch', fetchStub);
    await feed.fetchLinks(
      'https://www.get-in-it.de/jobsuche?thematicPriority=5&thematicPriority=36',
    );
    const asked = new URL(fetchStub.mock.calls[0][0]);
    expect(asked.searchParams.getAll('filter[thematic_priority][]')).toEqual(['5', '36']);
    expect(asked.searchParams.has('filter[homeOffice][]')).toBe(false);
  });

  it("lists each result as its posting page, in the API's order", async () => {
    vi.stubGlobal('fetch', answer(SEARCH_JSON));
    expect(await feed.fetchLinks(LINE)).toEqual([
      'https://www.get-in-it.de/jobsuche/p481207',
      'https://www.get-in-it.de/jobsuche/p652913',
      'https://www.get-in-it.de/jobsuche/p730846',
      'https://www.get-in-it.de/jobsuche/p918364',
    ]);
  });

  it('refuses a filter it cannot pass on, rather than widening the search', async () => {
    vi.stubGlobal('fetch', answer(SEARCH_JSON));
    await expect(
      feed.fetchLinks('https://www.get-in-it.de/jobsuche?thematicPriority=5&city=Berlin'),
    ).rejects.toThrow(/city/);
  });

  it('fails the line when the API refuses the call', async () => {
    vi.stubGlobal('fetch', answer('{"code":400}', 400));
    await expect(feed.fetchLinks(LINE)).rejects.toThrow(/400/);
  });
});

describe('getinitHandler.parseDetailPage', () => {
  it('reads title, company and date off the JSON-LD', () => {
    expect(getinitHandler.parseDetailPage!(POSTING, POSTING_URL)).toMatchObject({
      title: 'Senior Fullstack-Entwickler (m/w/d) – .NET & Angular oder Vue.js',
      company: 'Indigo Quarry',
      date: '2026-10-08T00:00:00+02:00',
    });
  });

  it("keeps the posting's sections with their headings and lists, and not the apply button", () => {
    const { description = '' } = getinitHandler.parseDetailPage!(POSTING, POSTING_URL);
    expect(description).toMatch(/^#+ .+/m);
    expect(description).toMatch(/^\s*[-*]\s+\S/m);
    expect(description).toContain('bis zu 100% Homeoffice möglich');
    expect(description).not.toContain('Jetzt bewerben');
  });

  it('reads the sections of a basic ad the same way', () => {
    const { description = '' } = getinitHandler.parseDetailPage!(BASIC_POSTING);
    expect(description).toContain('Wo Du mit anpacken kannst');
    expect(description).toContain('zu 100% aus dem Home-Office');
    expect(description).toMatch(/^\s*[-*]\s+\S/m);
  });
});

describe('getinitHandler.parseLocation', () => {
  it('reads every office the header lists', () => {
    expect(getinitHandler.parseLocation!(POSTING)).toBe('Bamberg, Gersthofen, München, Stuttgart');
  });

  it('keeps "bundesweit" (nationwide) beside the city', () => {
    expect(getinitHandler.parseLocation!(BASIC_POSTING)).toBe('bundesweit, Jena');
  });
});

describe('get in IT work types', () => {
  // The Home-Office badge sits on remote, hybrid and office-choice postings alike (2026-10-24).
  it('reads none, though both saved postings carry the Home-Office badge', () => {
    for (const html of [POSTING, BASIC_POSTING]) {
      expect(html).toContain('>Home-Office</div>');
      expect(getinitHandler.parseWorkTypes?.(html) ?? []).toEqual([]);
    }
  });
});

describe('getinitHandler.shouldSkipDetail', () => {
  it('keeps a posting', () => {
    expect(getinitHandler.shouldSkipDetail!(POSTING)).toBeNull();
  });

  it('skips the company page a withdrawn posting redirects to as closed', () => {
    const companyPage =
      '<html><head><title>Indigo Quarry</title></head><body><h1>Indigo Quarry</h1></body></html>';
    expect(getinitHandler.shouldSkipDetail!(companyPage)).toBe('closed');
  });
});
