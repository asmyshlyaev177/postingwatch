import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { remotefrontendjobsHandler } from '#src/handlers/remotefrontendjobs.js';
import { getHandler } from '#src/handlers/index.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const parse = (html: string) => remotefrontendjobsHandler.parseListPageLinks!(html);

describe('remotefrontendjobsHandler', () => {
  // source: https://www.remotefrontendjobs.com/api/jobs, as the browser renders it
  const links = parse(fixture('remotefrontendjobs-api.html'));

  it('returns the aggregated source postings', () => {
    expect(links.length).toBeGreaterThan(5);
    expect(links).toContain('https://www.dice.com/job-detail/76bae524-4816-4c04-a558-8de4557c465e');
    expect(links.some((u) => u.startsWith('https://jobicy.com/jobs/'))).toBe(true);
  });

  it('drops self-referencing links — those stub pages carry no description', () => {
    expect(
      parse('<pre>[{"link":"https://www.remotefrontendjobs.com/cmt5-fullstack"}]</pre>'),
    ).toEqual([]);
    expect(links.some((u) => u.includes('remotefrontendjobs.com'))).toBe(false);
  });

  it('deduplicates', () => {
    expect(new Set(links).size).toBe(links.length);
  });

  it('skips entries with a missing or unusable link', () => {
    const html = `<pre>[{"link":null},{"title":"no link"},{"link":"javascript:alert(1)"},
                   {"link":"https://jobicy.com/jobs/1-ok"}]</pre>`;
    expect(parse(html)).toEqual(['https://jobicy.com/jobs/1-ok']);
  });

  it('returns nothing rather than throwing on a non-JSON page', () => {
    expect(parse('<html><body><h1>502 Bad Gateway</h1></body></html>')).toEqual([]);
    expect(parse('<pre>{"error":"nope"}</pre>')).toEqual([]);
  });

  it('navigates to the feed, not the listing page', () => {
    expect(remotefrontendjobsHandler.resolveUrl!('https://www.remotefrontendjobs.com/')).toBe(
      'https://www.remotefrontendjobs.com/api/jobs',
    );
  });

  it('is registered for both the board and its feed', () => {
    expect(getHandler('https://www.remotefrontendjobs.com/')).toBe(remotefrontendjobsHandler);
    expect(getHandler('https://www.remotefrontendjobs.com/api/jobs')).toBe(
      remotefrontendjobsHandler,
    );
  });
});
