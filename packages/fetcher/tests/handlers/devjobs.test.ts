import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { devjobsHandler } from '#src/handlers/devjobs.js';
import { getHandler } from '#src/handlers/index.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const list = fixture('devjobs-list.html');
const detail = fixture('devjobs-detail.html');

describe('devjobsHandler registration', () => {
  it('is used for devjobs.at search and job pages', () => {
    expect(getHandler('https://devjobs.at/jobs/search?text=react')).toBe(devjobsHandler);
    expect(getHandler('https://devjobs.at/job/3ec79f3fcb018c48fc58eaf1942e3d0c')).toBe(
      devjobsHandler,
    );
  });
});

describe('devjobsHandler.parseListPageLinks', () => {
  const links = devjobsHandler.parseListPageLinks!(list);

  it('extracts /job/<id> detail links', () => {
    expect(links.length).toBeGreaterThan(0);
    expect(links).toContain('https://devjobs.at/job/3ec79f3fcb018c48fc58eaf1942e3d0c');
    for (const url of links) expect(url).toMatch(/^https:\/\/devjobs\.at\/job\/[0-9a-f]{16,}$/);
  });

  it('ignores the /jobs/<tag> and /jobs/<city> landing pages', () => {
    expect(links.some((u) => u.includes('/jobs/'))).toBe(false);
  });

  it('returns no duplicates', () => {
    expect(new Set(links).size).toBe(links.length);
  });
});

describe('devjobsHandler.parseDetailPage', () => {
  const meta = devjobsHandler.parseDetailPage!(detail);

  it('reads title, company and date from the JSON-LD JobPosting', () => {
    expect(meta.title).toBe('Senior Backend Engineer');
    expect(meta.company).toBe('Jade Ridge');
    expect(meta.date).toBe('2026-05-11');
  });

  it('prefers the JSON-LD description over the rendered page', () => {
    // The DOM copy starts with the fact sidebar ("Job Level Senior Job Feld …")
    // and trails into a similar-jobs rail.
    expect(markdownToText(meta.description!)).toMatch(/^Deine Rolle im Team/);
    expect(meta.description!.length).toBeGreaterThan(1000);
  });
});

describe('devjobsHandler detail gates', () => {
  it('reads the work model off the Arbeitsmodell fact', () => {
    expect(devjobsHandler.parseWorkTypes!(detail)).toEqual(['remote']);
  });

  it('picks remote when the company offers several models', () => {
    const html = '<dl><dt>Arbeitsmodell</dt><dd>Full Remote, Hybrid, Onsite</dd></dl>';
    expect(devjobsHandler.parseWorkTypes!(html)).toEqual(['remote']);
  });

  it('maps the on-site-only spelling devjobs uses', () => {
    expect(
      devjobsHandler.parseWorkTypes!('<dl><dt>Arbeitsmodell</dt><dd>Onsite</dd></dl>'),
    ).toEqual(['on-site']);
    expect(
      devjobsHandler.parseWorkTypes!('<dl><dt>Arbeitsmodell</dt><dd>Hybrid</dd></dl>'),
    ).toEqual(['hybrid']);
  });

  it('reads the location off the Ort fact', () => {
    expect(devjobsHandler.parseLocation!(detail)).toBe('Wien');
  });

  it('answers unknown rather than guessing when the fact is missing', () => {
    expect(devjobsHandler.parseWorkTypes!('')).toEqual([]);
    expect(devjobsHandler.parseWorkTypes!('<p>Remote-first company. Remote jobs.</p>')).toEqual([]);
  });
});
