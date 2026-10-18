import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { getHandler } from '#src/handlers/index.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const URL = 'https://www.onlyfrontendjobs.com/jobs/senior-design-engineer-garnet-meadow-4817';
const handler = () => getHandler(URL);
const detailOf = (html: string) => handler().parseDetailPage!(html, URL);
const workTypesOf = (html: string) => handler().parseWorkTypes?.(html, URL) ?? [];

const JSON_LD = fixture('onlyfrontendjobs-detail-jsonld.html');
// Scripts removed, as both detail readers hand it to a handler.
const LABEL = fixture('onlyfrontendjobs-detail-label.html');
const HEADER_LINE = 'Remote · Senior · 14 days ago';

describe('onlyfrontendjobs routing', () => {
  it('handles onlyfrontendjobs.com postings', () => {
    expect(handler().name).toBe('onlyfrontendjobs');
  });
});

describe('onlyfrontendjobsHandler.parseDetailPage date', () => {
  it('reads the JSON-LD datePosted where the page has one', () => {
    expect(detailOf(JSON_LD).date).toBe('2026-10-15');
  });

  it("reads the header's relative label without JSON-LD, not a similar job's", () => {
    expect(LABEL).toContain('Yesterday');
    expect(detailOf(LABEL).date).toBe('14 days ago');
  });
});

describe('onlyfrontendjobsHandler.parseDetailPage fields', () => {
  it('reads the company from the header link, not a similar-job card', () => {
    expect(LABEL).toContain('href="/companies/jade-quarry"');
    expect(detailOf(LABEL).company).toBe('Garnet Meadow');
    expect(detailOf(JSON_LD).company).toBe('Lichen Quarry');
  });

  it('leaves the company unknown when the header has no company link', () => {
    const html = LABEL.replace(
      /<a[^>]*href="\/companies\/garnet-meadow"[^>]*>Garnet Meadow<\/a>/,
      '',
    );
    expect(detailOf(html).company).toBeUndefined();
  });

  it('reads the title off the h1 without JSON-LD', () => {
    expect(detailOf(LABEL).title).toBe('Senior Design Engineer');
  });

  it("takes the board's rewrite from About on, without Quick Take, similar jobs or footer", () => {
    for (const html of [LABEL, JSON_LD]) {
      const description = detailOf(html).description ?? '';
      expect(description).toMatch(/^\W*🏢 About/);
      expect(description).toContain('Nice to Have');
      expect(description).not.toContain('Quick Take');
      expect(description).not.toContain('Front End Engineer, Marketing');
      expect(description).not.toContain('All rights reserved');
    }
  });

  it('answers nothing for an empty page', () => {
    expect(detailOf('')).toEqual({});
  });
});

describe('onlyfrontendjobsHandler.parseWorkTypes', () => {
  it('reads the header line "Remote · …" as remote, though the similar jobs say Hybrid', () => {
    expect(LABEL).toContain('Hybrid');
    expect(workTypesOf(LABEL)).toEqual(['remote']);
    expect(workTypesOf(JSON_LD)).toEqual(['remote']);
  });

  it.each([
    ['Hybrid · Senior · 14 days ago', ['hybrid']],
    ['On-site · Mid · 2 days ago', ['on-site']],
    ['Onsite · Mid · 2 days ago', ['on-site']],
    ['In-office · Mid · 2 days ago', ['on-site']],
    ['Contract · Mid · 2 days ago', []],
  ])('reads "%s" as %j', (line, expected) => {
    expect(workTypesOf(LABEL.replace(HEADER_LINE, line))).toEqual(expected);
  });

  it('defers an empty page to the model', () => {
    expect(workTypesOf('')).toEqual([]);
  });
});

describe('onlyfrontendjobsHandler.parseLocation', () => {
  it('reads the header place, which the JSON-LD shortens to a country code', () => {
    expect(handler().parseLocation?.(LABEL, URL)).toBe('Remote - APAC/EMEA');
    expect(handler().parseLocation?.(JSON_LD, URL)).toBe('Remote - Australia');
  });

  it('answers null for an empty page', () => {
    expect(handler().parseLocation?.('', URL) ?? null).toBeNull();
  });
});
