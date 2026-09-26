import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { nodeskHandler } from '#src/handlers/nodesk.js';
import { getHandler } from '#src/handlers/index.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const list = fixture('nodesk-list.html');
const detail = fixture('nodesk-detail.html');
const expired = fixture('nodesk-detail-expired.html');

describe('nodeskHandler registration', () => {
  it('is used for nodesk list and job pages', () => {
    expect(getHandler('https://nodesk.co/remote-jobs/')).toBe(nodeskHandler);
    expect(getHandler('https://nodesk.co/remote-jobs/jade-bridge-software-engineer/')).toBe(
      nodeskHandler,
    );
  });
});

describe('nodeskHandler.parseListPageLinks', () => {
  const links = nodeskHandler.parseListPageLinks!(list);

  it('extracts the job-card links', () => {
    expect(links.length).toBeGreaterThan(10);
    for (const url of links) expect(url).toMatch(/^https:\/\/nodesk\.co\/remote-jobs\/[^/]+\/$/);
  });

  it('ignores category pages, which share the /remote-jobs/ namespace', () => {
    for (const slug of ['design', 'engineering', 'sales', 'full-time', 'emea', 'react']) {
      expect(links).not.toContain(`https://nodesk.co/remote-jobs/${slug}/`);
    }
  });

  it('ignores the "All Remote Companies" / "Create Company Profile" nav cards', () => {
    expect(links.some((u) => u.includes('/remote-companies'))).toBe(false);
  });

  it('takes only cards that name a hiring company', () => {
    const html = `<ul>
      <li><h2><a href="/remote-jobs/acme-frontend-engineer/">Frontend Engineer</a></h2>
          <h3><a href="/remote-companies/acme/">Acme</a></h3></li>
      <li><h2><a href="/remote-jobs/design/">Design Jobs</a></h2></li>
    </ul>`;
    expect(nodeskHandler.parseListPageLinks!(html)).toEqual([
      'https://nodesk.co/remote-jobs/acme-frontend-engineer/',
    ]);
  });

  it('returns no duplicates', () => {
    expect(new Set(links).size).toBe(links.length);
  });
});

describe('nodeskHandler.parseDetailPage', () => {
  const meta = nodeskHandler.parseDetailPage!(detail);

  it('reads title, company, date and description from the JSON-LD JobPosting', () => {
    expect(meta.title).toBe('Software engineer');
    expect(meta.company).toBe('Jade Bridge');
    expect(meta.date).toBe('2026-07-10');
    expect(meta.description!.length).toBeGreaterThan(200);
  });

  it('reads the hiring region from applicantLocationRequirements', () => {
    expect(nodeskHandler.parseLocation!(detail)).toBe('Anywhere');
  });
});

describe('nodeskHandler.shouldSkipDetail', () => {
  it('drops expired postings, which stay listed with their body replaced', () => {
    expect(nodeskHandler.shouldSkipDetail!(expired)).toBe('expired');
  });

  it('keeps a live posting', () => {
    expect(nodeskHandler.shouldSkipDetail!(detail)).toBeNull();
  });

  it('does not fire on prose that merely mentions expiry', () => {
    expect(
      nodeskHandler.shouldSkipDetail!('<p>This job expired policy does not apply.</p>'),
    ).toBeNull();
  });
});
