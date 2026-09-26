import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { leverHandler } from '#src/handlers/lever.js';
import { ashbyHandler } from '#src/handlers/ashby.js';
import { smartrecruitersHandler } from '#src/handlers/smartrecruiters.js';
import { recruiteeHandler } from '#src/handlers/recruitee.js';
import { jobviteHandler } from '#src/handlers/jobvite.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

describe('leverHandler.parseDetailPage (JSON-LD in <body>)', () => {
  const m = leverHandler.parseDetailPage!(
    fixture('lever-detail.html'),
    'https://jobs.lever.co/hazel-marsh/0af577f3-813d-4763-9733-c6aaeb5211e7',
  );
  it('reads title/company/date/description', () => {
    expect(m.title).toBe('Frontend Developer (React)');
    expect(m.company).toBe('Hazel Marsh');
    expect(m.date).toBe('2026-06-23');
    expect(m.description!.length).toBeGreaterThan(500);
  });
  it('does not report a location (unreliable "All" filter node)', () => {
    expect(leverHandler.parseLocation).toBeUndefined();
  });
});

describe('ashbyHandler.parseDetailPage (JSON-LD in <head>)', () => {
  const html = fixture('ashby-detail.html');
  const m = ashbyHandler.parseDetailPage!(html);
  it('reads title/company/date/description', () => {
    expect(m.title).toBe('Software Engineer, Product (Frontend-leaning)');
    expect(m.company).toBe('Pine Otter');
    expect(m.date).toBe('2026-07-01');
    expect(m.description!.length).toBeGreaterThan(500);
  });
  it('parses a location', () => {
    expect(ashbyHandler.parseLocation!(html)).toContain('United States');
  });
});

describe('smartrecruitersHandler.parseDetailPage (Microdata)', () => {
  const html = fixture('smartrecruiters-detail.html');
  const m = smartrecruitersHandler.parseDetailPage!(html);
  it('reads title/company/date/description from itemprop nodes', () => {
    expect(m.title).toBe('Front End Developer (React & Next)');
    expect(m.company).toBe('Basalt Walrus');
    expect(m.date).toMatch(/^2026-07-01/);
    expect(m.description!.length).toBeGreaterThan(500);
  });
  it('parses the formattedAddress location', () => {
    expect(smartrecruitersHandler.parseLocation!(html)).toBe('Valencia, Valencia, Spain');
  });
});

describe('recruiteeHandler.parseDetailPage (JSON-LD in <head>)', () => {
  const html = fixture('recruitee-detail.html');
  const m = recruiteeHandler.parseDetailPage!(html);
  it('reads title/company/date/description', () => {
    expect(m.title).toBe('Senior React Native & React Engineer LATAM');
    expect(m.company).toBe('Cinder Atlas');
    expect(m.date).toBe('2026-06-29');
    expect(m.description!.length).toBeGreaterThan(500);
  });
  it('parses a location', () => {
    expect(recruiteeHandler.parseLocation!(html)).toContain('Brazil');
  });
});

describe('jobviteHandler.parseDetailPage (JSON-LD in <body>)', () => {
  const m = jobviteHandler.parseDetailPage!(
    fixture('jobvite-detail.html'),
    'https://jobs.jobvite.com/zinc-falcon/job/q61kPdtG',
  );
  it('reads title/date/description and recovers company from the URL', () => {
    expect(m.title).toBe('Sr Software Engineer - Frontend');
    expect(m.company).toBe('zinc-falcon');
    expect(m.date).toBe('2026-06-22');
    expect(m.description!.length).toBeGreaterThan(500);
  });
});
