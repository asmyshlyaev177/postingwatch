import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { nofluffjobsHandler } from '#src/handlers/nofluffjobs.js';
import { getHandler } from '#src/handlers/index.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const list = fixture('nofluffjobs-list.html');
const detail = fixture('nofluffjobs-detail.html');

describe('nofluffjobsHandler registration', () => {
  it('is used for nofluffjobs list and job pages', () => {
    expect(getHandler('https://nofluffjobs.com/remote/frontend?sort=newest')).toBe(
      nofluffjobsHandler,
    );
    expect(getHandler('https://nofluffjobs.com/job/react-developer-umber-bridge-remote')).toBe(
      nofluffjobsHandler,
    );
  });
});

describe('nofluffjobsHandler.parseListPageLinks', () => {
  const links = nofluffjobsHandler.parseListPageLinks!(list);

  it('extracts /job/<slug> detail links', () => {
    expect(links.length).toBeGreaterThan(5);
    for (const url of links) expect(url).toMatch(/^https:\/\/nofluffjobs\.com\/job\/[^/]+$/);
  });

  it('normalizes the localized /pl/job/… and /ua-ru/job/… variants onto one URL', () => {
    const html = `<a href="/job/react-dev-remote"></a>
      <a href="https://nofluffjobs.com/pl/job/react-dev-remote"></a>
      <a href="https://nofluffjobs.com/ua-ru/job/react-dev-remote"></a>`;
    expect(nofluffjobsHandler.parseListPageLinks!(html)).toEqual([
      'https://nofluffjobs.com/job/react-dev-remote',
    ]);
  });

  it('ignores the /remote/<category> navigation links', () => {
    expect(links.some((u) => u.includes('/remote/'))).toBe(false);
  });

  it('returns no duplicates', () => {
    expect(new Set(links).size).toBe(links.length);
  });
});

describe('nofluffjobsHandler.parseDetailPage', () => {
  const meta = nofluffjobsHandler.parseDetailPage!(detail);

  it('reads title, company and date from the JSON-LD JobPosting', () => {
    expect(meta.title).toBe('Senior React Developer');
    expect(meta.company).toBe('Willow Harbor');
    expect(meta.date).toBe('2026-07-17');
  });

  it('reads every posting section, which JSON-LD alone does not carry', () => {
    // JSON-LD holds only #posting-description; the requirements and
    // responsibilities live in sibling sections.
    const words = markdownToText(meta.description!);
    expect(words).toContain('At least 5+ years of experience');
    expect(words).toContain('Your responsibilities');
    expect(meta.description!.length).toBeGreaterThan(3000);
  });

  it('stops short of the "similar offers" rail', () => {
    expect(meta.description).not.toContain('nfjPostingListItem');
  });

  it('detects work type and the applicant location requirement', () => {
    expect(nofluffjobsHandler.parseWorkTypes!(detail)).toEqual(['remote']);
    expect(nofluffjobsHandler.parseLocation!(detail)).toBe('Poland');
  });
});

describe('nofluffjobsHandler.parseWorkTypes', () => {
  const pin = (label: string) =>
    `<span data-cy="location_pin" class="tw-flex"><span> ${label} </span><span class="tw-shrink-0"><span> +1 </span></span></span>`;
  const telecommute = `<script type="application/ld+json">${JSON.stringify({
    '@type': 'JobPosting',
    jobLocationType: 'TELECOMMUTE',
  })}</script>`;

  it('reads a hybrid offer off its location pin, which the JSON-LD leaves unmarked', () => {
    expect(nofluffjobsHandler.parseWorkTypes!(pin('Hybrid'))).toEqual(['hybrid']);
  });

  it('confirms remote from the JSON-LD', () => {
    expect(nofluffjobsHandler.parseWorkTypes!(telecommute + pin('Krakow'))).toEqual(['remote']);
    expect(nofluffjobsHandler.parseWorkTypes!(pin('Krakow'))).toEqual([]);
  });
});
