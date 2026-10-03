import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { landingjobsHandler } from '#src/handlers/landingjobs.js';
import { getHandler } from '#src/handlers/index.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const list = fixture('landingjobs-list.html');
const detail = fixture('landingjobs-detail.html');

describe('landingjobsHandler registration', () => {
  it('is used for landing.jobs list and job pages', () => {
    expect(getHandler('https://landing.jobs/jobs?page=1&gr=true')).toBe(landingjobsHandler);
    expect(
      getHandler('https://landing.jobs/at/ivory-bison/senior-software-engineer-in-global'),
    ).toBe(landingjobsHandler);
  });
});

describe('landingjobsHandler.parseListPageLinks', () => {
  const links = landingjobsHandler.parseListPageLinks!(list);

  it('extracts /at/<company>/<slug> detail links from the server-rendered cards', () => {
    expect(links.length).toBeGreaterThan(10);
    for (const url of links) expect(url).toMatch(/^https:\/\/landing\.jobs\/at\/[^/]+\/[^/]+$/);
  });

  it('ignores the /at/<company> profile link each card also carries', () => {
    expect(list).toContain('href="/at/quartz-harbor-pt"');
    expect(links).not.toContain('https://landing.jobs/at/quartz-harbor-pt');
    expect(links).toContain('https://landing.jobs/at/quartz-harbor-pt/sap-tech-consultant');
  });

  it('ignores the /jobs/for/<skill> tag links', () => {
    expect(links.some((u) => u.includes('/jobs/for/'))).toBe(false);
  });

  it('returns no duplicates', () => {
    expect(new Set(links).size).toBe(links.length);
  });
});

describe('landingjobsHandler.parseDetailPage', () => {
  const meta = landingjobsHandler.parseDetailPage!(detail);

  it('reads title, company and date from the JSON-LD JobPosting', () => {
    expect(meta.title).toBe('Senior Software Engineer');
    expect(meta.company).toBe('Ivory Bison');
    expect(meta.date).toBe('2025-10-23');
  });

  it('takes the whole posting from JSON-LD, not the first page section', () => {
    // .lj-job-summary__content repeats per section; the first one is the ~200
    // char eligibility blurb, which is not the description.
    expect(meta.description!.length).toBeGreaterThan(1000);
    expect(meta.description).toContain('Responsibilities');
  });

  it('detects the remote work type', () => {
    expect(landingjobsHandler.parseWorkTypes!(detail)).toEqual(['remote']);
  });

  it('does not report a location — a global posting lists every country', () => {
    expect(landingjobsHandler.parseLocation).toBeUndefined();
  });
});
