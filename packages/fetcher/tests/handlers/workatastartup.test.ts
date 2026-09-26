import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { workatastartupHandler } from '#src/handlers/workatastartup.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const parse = (html: string) => workatastartupHandler.parseListPageLinks!(html);

describe('workatastartupHandler.parseListPageLinks', () => {
  it('extracts absolute /jobs/<id> URLs from live fixture', () => {
    const links = parse(fixture('workatastartup-list.html'));
    expect(links.length).toBeGreaterThan(50);
    expect(links).toContain('https://www.workatastartup.com/jobs/54769774');
  });

  it('all returned URLs are /jobs/<digits> only', () => {
    const links = parse(fixture('workatastartup-list.html'));
    for (const url of links) {
      expect(url).toMatch(/^https:\/\/www\.workatastartup\.com\/jobs\/\d+$/);
    }
  });

  it('deduplicates and ignores role-landing / company links', () => {
    const html = `
      <a href="/jobs/54769774">Job</a>
      <a href="https://www.workatastartup.com/jobs/54769774">Job dup</a>
      <a href="/jobs/98750020">Other</a>
      <a href="/jobs/l/software-engineer">Role landing</a>
      <a href="/companies/onyx-anchor">Company</a>
      <a href="/companies/onyx-anchor/website">Website</a>
    `;
    const links = parse(html);
    expect(links).toEqual([
      'https://www.workatastartup.com/jobs/54769774',
      'https://www.workatastartup.com/jobs/98750020',
    ]);
  });
});

describe('workatastartupHandler.parseDetailPage', () => {
  it('reads title from og:title, company from the h1 anchor, description from every .prose', () => {
    const { title, company, description } = workatastartupHandler.parseDetailPage!(
      fixture('workatastartup-detail.html'),
    );
    expect(title).toBe('Frontend Engineer (Poland, Romania, Ukraine) at Onyx Anchor');
    expect(company).toBe('Onyx Anchor');
    // Chips first, then the company blurb, the role and the stack — the first
    // .prose alone was the blurb, and three real postings passed on it.
    expect(description).toMatch(/^PL \/ UA \/ RO \/ Remote \(PL; UA; RO\)/);
    expect(description).toContain('Onyx Anchor provides tooling');
    expect(description).toContain('As a Frontend Engineer');
    expect(description).toContain('React/NextJS');
  });
});

describe('workatastartupHandler.parseLocation / parseWorkType', () => {
  it('reads the first header chip as location', () => {
    expect(workatastartupHandler.parseLocation!(fixture('workatastartup-detail.html'))).toBe(
      'PL / UA / RO / Remote (PL; UA; RO)',
    );
  });

  it('detects remote from the location chip', () => {
    expect(workatastartupHandler.parseWorkType!(fixture('workatastartup-detail.html'))).toBe(
      'remote',
    );
  });

  it('classifies chip keywords', () => {
    // parseWorkType reads the first span.inline-flex chip under the h1's parent.
    const wrap = (txt: string) => `<div><h1>x</h1><span class="inline-flex">${txt}</span></div>`;
    expect(workatastartupHandler.parseWorkType!(wrap('Berlin / Hybrid'))).toBe('hybrid');
    expect(workatastartupHandler.parseWorkType!(wrap('New York, NY'))).toBe('on-site');
    expect(workatastartupHandler.parseWorkType!('<div></div>')).toBeNull();
  });
});
