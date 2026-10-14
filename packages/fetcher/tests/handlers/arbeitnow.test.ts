import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { arbeitnowHandler } from '#src/handlers/arbeitnow.js';
import { getHandler } from '#src/handlers/index.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const list = fixture('arbeitnow-list.html');
const detail = fixture('arbeitnow-detail.html');
const hybridDetail = fixture('arbeitnow-detail-hybrid.html');

describe('arbeitnowHandler registration', () => {
  it('is used for arbeitnow list and job pages', () => {
    expect(getHandler('https://www.arbeitnow.com/jobs/locations/remote?search=react')).toBe(
      arbeitnowHandler,
    );
    expect(getHandler('https://www.arbeitnow.com/jobs/companies/garnet-kestrel/remote-x-1')).toBe(
      arbeitnowHandler,
    );
  });
});

describe('arbeitnowHandler.parseListPageLinks', () => {
  const links = arbeitnowHandler.parseListPageLinks!(list);

  it('extracts /jobs/companies/<company>/<slug> detail links', () => {
    expect(links.length).toBeGreaterThan(10);
    for (const url of links)
      expect(url).toMatch(/^https:\/\/www\.arbeitnow\.com\/jobs\/companies\/[^/]+\/[^/]+$/);
  });

  it('ignores company profile pages, which share the /jobs/companies/ prefix', () => {
    expect(links).not.toContain('https://www.arbeitnow.com/jobs/companies/garnet-kestrel');
  });

  it('ignores the /jobs/<tag> category pages', () => {
    expect(links.some((u) => /\/jobs\/(ai|backend|android)$/.test(u))).toBe(false);
  });

  it('returns no duplicates', () => {
    expect(new Set(links).size).toBe(links.length);
  });
});

describe('arbeitnowHandler.parseDetailPage', () => {
  const meta = arbeitnowHandler.parseDetailPage!(detail);

  it('reads title, company and date from the JSON-LD JobPosting', () => {
    expect(meta.title).toBe('Founding Full Stack Engineer');
    expect(meta.company).toBe('Garnet Kestrel');
    expect(meta.date).toBe('2026-08-01 12:46:50+02');
  });

  it('yields a date the age check can parse', () => {
    expect(Number.isNaN(new Date(meta.date!).getTime())).toBe(false);
  });

  it('reads the description body from [itemprop=description]', () => {
    expect(markdownToText(meta.description!)).toMatch(/^About the Role/);
    expect(meta.description!.length).toBeGreaterThan(1000);
  });

  it('detects the remote work type', () => {
    expect(arbeitnowHandler.parseWorkTypes!(detail)).toEqual(['remote']);
  });
});

describe('arbeitnowHandler.parseWorkTypes', () => {
  it('answers unknown for a hybrid posting rather than confirming remote', () => {
    // "Head of Engineering (Berlin, hybrid)" ships no jobLocationType. It still
    // surfaces in the /jobs/locations/remote list, and the page chrome is full
    // of the word "remote" — a confirmed work type would outrank the LLM here.
    expect(arbeitnowHandler.parseWorkTypes!(hybridDetail)).toEqual([]);
  });
});
