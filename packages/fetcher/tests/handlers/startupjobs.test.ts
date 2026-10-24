import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { startupjobsHandler } from '#src/handlers/startupjobs.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 and scrubbed, so names and ids are mocks. The list is the search as the browser
// draws it (the served HTML carries no cards), scripts removed; the postings are what
// fetchPageHttp hands the parsers. -detail offers hybrid, on-site and remote, -remote is remote
// only, -multi names two cities, -expired is a posting whose time ran out.
const SEARCH = 'https://www.startupjobs.cz/nabidky?klicove-slovo=full-stack&pracovni-rezim=remote';
const POSTING = 'https://www.startupjobs.cz/nabidka/43864694/backend-rust-developer';

const anchors = (hrefs: string[]) => hrefs.map((href) => `<a href="${href}">x</a>`).join('');

describe('the startupjobs.cz registry entry', () => {
  it('takes the search and the postings', () => {
    expect(getHandler(SEARCH)).toBe(startupjobsHandler);
    expect(getHandler(POSTING)).toBe(startupjobsHandler);
    expect(getHandler('https://startupjobs.cz/nabidky')).toBe(startupjobsHandler);
  });

  it('leaves other sites naming it to their own handlers', () => {
    expect(getHandler(`https://example.com/out?to=${POSTING}`).name).toBe('generic');
    expect(getHandler('https://www.startupjobs.cz.example.com/nabidka/1/x').name).toBe('generic');
    expect(getHandler('https://startup.jobs/frontend-engineer-acme-123456').name).not.toBe(
      startupjobsHandler.name,
    );
  });
});

describe('startupjobsHandler.parseListPageLinks', () => {
  const parse = (html: string) => startupjobsHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 20 result cards in listing order, each once", () => {
    const links = parse(fixture('startupjobs-list.html'));
    expect(links).toHaveLength(20);
    expect(links[0]).toBe(
      'https://www.startupjobs.cz/nabidka/23110445/remote-full-stack-developer-react-node-js',
    );
    expect(links.at(-1)).toBe(
      'https://www.startupjobs.cz/nabidka/14879613/senior-b2b-obchodni-zastupce-pro-saas-indigo-pebble',
    );
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/www\.startupjobs\.cz\/nabidka\/\d+\/[a-z0-9-]+$/);
    }
  });

  it('cuts a link to its path and lists a posting once', () => {
    const html = anchors([
      '/nabidka/12345678/frontend-developer?utm_source=x#apply',
      'https://startupjobs.cz/nabidka/12345678/frontend-developer',
    ]);
    expect(parse(html)).toEqual(['https://www.startupjobs.cz/nabidka/12345678/frontend-developer']);
  });

  it('skips search, field and company pages and other hosts', () => {
    const html = anchors([
      '/nabidky?pracovni-rezim=remote',
      '/nabidky/front-end-vyvojar',
      '/startup/cobalt-heron',
      '/nabidka/frontend-developer',
      'https://www.example.com/nabidka/12345678/frontend-developer',
    ]);
    expect(parse(html)).toEqual([]);
  });
});

describe('startupjobsHandler.parseDetailPage', () => {
  it('reads title, company, date and the whole description off the JSON-LD', () => {
    const parsed = startupjobsHandler.parseDetailPage!(fixture('startupjobs-detail.html'));
    expect(parsed.title).toBe('Backend Rust Developer');
    expect(parsed.company).toBe('Ivory Vista');
    expect(parsed.date).toBe('2026-07-22T09:31:11.000Z');
    const text = markdownToText(parsed.description!);
    expect(text).toMatch(/^✨ What awaits you here:/);
    expect(text).toMatch(/responsible and effective application of AI tools\.$/);
  });

  it('reads a Czech posting as it is written', () => {
    const parsed = startupjobsHandler.parseDetailPage!(fixture('startupjobs-detail-remote.html'));
    expect(parsed.company).toBe('Quartz Heron');
    expect(parsed.date).toBe('2026-10-19T14:18:10.000Z');
    expect(markdownToText(parsed.description!)).toContain('Hledáme Node.js developera');
  });
});

describe('startupjobsHandler.parseWorkTypes', () => {
  it('reports every work mode the posting is tagged with', () => {
    const read = (name: string) => startupjobsHandler.parseWorkTypes!(fixture(name)).toSorted();
    expect(read('startupjobs-detail.html')).toEqual(['hybrid', 'on-site', 'remote']);
    expect(read('startupjobs-detail-multi.html')).toEqual(['hybrid', 'on-site']);
    expect(read('startupjobs-detail-remote.html')).toEqual(['remote']);
  });

  it('reads the English tag links too, and nothing from prose', () => {
    const html =
      anchors(['/jobs?work-mode=hybrid']) + '<p>Full remote, práce na dálku, hybrid.</p>';
    expect(startupjobsHandler.parseWorkTypes!(html)).toEqual(['hybrid']);
    expect(startupjobsHandler.parseWorkTypes!('<p>Full remote</p>')).toEqual([]);
  });
});

describe('startupjobsHandler.parseLocation', () => {
  it('names every place of a posting', () => {
    expect(startupjobsHandler.parseLocation!(fixture('startupjobs-detail.html'))).toBe(
      'Praha, Hlavní město Praha, Česko',
    );
    expect(startupjobsHandler.parseLocation!(fixture('startupjobs-detail-multi.html'))).toBe(
      'Praha, Hlavní město Praha, Česko; Brno, Jihomoravský kraj, Česko',
    );
  });

  it("reads a remote posting's country, which stands in for its missing place", () => {
    expect(startupjobsHandler.parseLocation!(fixture('startupjobs-detail-remote.html'))).toBe(
      'Česko',
    );
  });
});

describe('startupjobsHandler.shouldSkipDetail', () => {
  it('skips an expired posting and keeps a live one', () => {
    expect(startupjobsHandler.shouldSkipDetail!(fixture('startupjobs-detail-expired.html'))).toBe(
      'closed',
    );
    expect(startupjobsHandler.shouldSkipDetail!(fixture('startupjobs-detail.html'))).toBeNull();
  });
});
