import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { levelsfyiHandler, parseListPageLinks } from '#src/handlers/levelsfyi.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const parseDetail = (html: string) => levelsfyiHandler.parseDetailPage!(html);
const parseWorkTypes = (html: string) => levelsfyiHandler.parseWorkTypes!(html);

describe('levelsfyi.parseListPageLinks', () => {
  it('extracts jobId URLs from the live list fixture', () => {
    const links = parseListPageLinks(fixture('levelsfyi-list.html'));
    expect(links.length).toBeGreaterThan(0);
    for (const url of links) {
      expect(url).toMatch(/^https:\/\/www\.levels\.fyi\/jobs\?jobId=[a-z0-9]+$/i);
    }
  });

  // levels.fyi switched job ids from long digit strings to base36 on
  // 2026-09-21; a digits-only rule drops every link the board now serves.
  it('accepts base36 job ids alongside the older numeric ones', () => {
    const html = `
      <a href="/jobs?jobId=0onkt9m5fluck">New-style id</a>
      <a href="/jobs?jobId=268732060295677910">Old-style id</a>
    `;
    expect(parseListPageLinks(html)).toEqual([
      'https://www.levels.fyi/jobs?jobId=0onkt9m5fluck',
      'https://www.levels.fyi/jobs?jobId=268732060295677910',
    ]);
  });

  it('deduplicates repeated card links', () => {
    const html = `
      <a href="/jobs?jobId=123456789">Job A</a>
      <a href="https://www.levels.fyi/jobs?jobId=123456789">Job A again</a>
      <a href="/jobs?jobId=987654321">Job B</a>
    `;
    expect(parseListPageLinks(html)).toEqual([
      'https://www.levels.fyi/jobs?jobId=123456789',
      'https://www.levels.fyi/jobs?jobId=987654321',
    ]);
  });

  it('ignores non-jobId links and external links', () => {
    const html = `
      <a href="/jobs">All jobs</a>
      <a href="/salaries">Salaries</a>
      <a href="https://example.com/jobs?jobId=111">External</a>
      <a href="/jobs?jobId=abc">Too short to be an id</a>
    `;
    expect(parseListPageLinks(html)).toHaveLength(0);
  });
});

describe('levelsfyiHandler.parseDetailPage', () => {
  it('extracts title, company, date, description from the live detail fixture', () => {
    const result = parseDetail(fixture('levelsfyi-detail.html'));
    expect(result.title).toBeTruthy();
    expect(result.company).toBeTruthy();
    expect(result.date).toBeTruthy();
    expect(result.description).toBeTruthy();
  });

  it('parses 4-part detailsRow (with location)', () => {
    const html = `
      <div class="x__jobTitleRow"><h1>Frontend Engineer</h1></div>
      <div class="x__detailsRow">Acme Corp · 2 days ago · Remote, USA · Fully Remote</div>
      <div class="x__aboutContainer">We are looking for a skilled frontend engineer with strong React and TypeScript skills.</div>
    `;
    const result = parseDetail(html);
    expect(result.title).toBe('Frontend Engineer');
    expect(result.company).toBe('Acme Corp');
    expect(result.date).toBe('2 days ago');
    expect(result.description).toBeTruthy();
  });

  it('parses 3-part detailsRow (no location)', () => {
    const html = `
      <div class="x__jobTitleRow"><h1>Staff Engineer</h1></div>
      <div class="x__detailsRow">Umber Summit · a day ago · Fully Remote</div>
    `;
    const result = parseDetail(html);
    expect(result.title).toBe('Staff Engineer');
    expect(result.company).toBe('Umber Summit');
    expect(result.date).toBe('a day ago');
  });
});

describe('levelsfyiHandler.parseWorkTypes', () => {
  it('reads work type from the live detail fixture', () => {
    const types = parseWorkTypes(fixture('levelsfyi-detail.html'));
    expect(types).toHaveLength(1);
    expect(['remote', 'hybrid', 'on-site']).toContain(types[0]);
  });

  it('maps Fully Remote to remote (4 parts)', () => {
    expect(
      parseWorkTypes(`<div class="x__detailsRow">Acme · a day ago · NYC · Fully Remote</div>`),
    ).toEqual(['remote']);
  });

  it('maps Fully Remote to remote (3 parts, no location)', () => {
    expect(
      parseWorkTypes(`<div class="x__detailsRow">Umber Summit · a day ago · Fully Remote</div>`),
    ).toEqual(['remote']);
  });

  it('maps Hybrid to hybrid', () => {
    expect(
      parseWorkTypes(`<div class="x__detailsRow">Acme · a day ago · NYC · Hybrid</div>`),
    ).toEqual(['hybrid']);
  });

  it('maps On-site to on-site', () => {
    expect(
      parseWorkTypes(`<div class="x__detailsRow">Acme · a day ago · NYC · On-site</div>`),
    ).toEqual(['on-site']);
  });

  it('returns null when detailsRow is missing', () => {
    expect(parseWorkTypes('<html><body><h1>Job</h1></body></html>')).toEqual([]);
  });
});
