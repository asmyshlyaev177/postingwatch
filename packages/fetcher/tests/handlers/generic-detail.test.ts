import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { genericHandler } from '#src/handlers/generic.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const parse = (html: string) => genericHandler.parseDetailPage!(html);

// ── Live fixtures ────────────────────────────────────────────────────────────

describe('genericHandler.parseDetailPage — live fixtures', () => {
  it('extracts title from greenhouse detail page', () => {
    // source: https://job-boards.greenhouse.io/cedar-harbor/jobs/98517448
    const { title } = parse(fixture('greenhouse-detail.html'));
    expect(title).toBe('React Developer (Contract) - USA');
  });

  it('extracts title and body-text date from workable detail page', () => {
    // source: https://jobs.workable.com/view/1P8ES3QghjArKT8uTFxKXf/...
    const { title, date } = parse(fixture('workable-detail.html'));
    expect(title).toBe('Software Engineer (Django + React Native)');
    expect(date).toBeTruthy(); // "today" or similar relative date from body text
  });

  it('extracts title from ycombinator detail page', () => {
    // source: https://www.ycombinator.com/companies/basalt-beacon/jobs/qWvLdJq-...
    const { title } = parse(fixture('ycombinator-detail.html'));
    expect(title).toBe('Product Engineer, Basalt Beacon Platform');
  });

  // Regression: an aggregator (reactjobs.io) reposting a greenhouse listing
  // embeds the full JobPosting as JSON-LD. The generic handler must surface its
  // company + description — without a description, simhash dedup falls back to
  // the noisy full pageText and drifts past the Hamming threshold vs the same
  // job's clean handler-parsed description on greenhouse, missing the dup.
  it('extracts company + description from reactjobs JSON-LD', () => {
    // source: https://reactjobs.io/react-jobs/hazel-harbor/40095323-front-end-software-engineer-reacttypescript
    const { title, company, description } = parse(fixture('reactjobs-detail.html'));
    expect(title).toBe('Front-End Software Engineer (React/Typescript)');
    expect(company).toBe('Hazel Harbor');
    // Must be long enough that simhashInput uses the description, not pageText.
    expect(description?.length ?? 0).toBeGreaterThanOrEqual(200);
    expect(description).toContain('Hazel Harbor');
  });
});

// ── Unit tests — title extraction ────────────────────────────────────────────

describe('genericHandler.parseDetailPage — title extraction', () => {
  it('prefers h1 over document title', () => {
    const html = `
      <html>
        <head><title>Senior React Engineer - Acme Corp | Jobs</title></head>
        <body><h1>Senior React Engineer</h1></body>
      </html>`;
    expect(parse(html).title).toBe('Senior React Engineer');
  });

  it('falls back to <title> when h1 is absent', () => {
    const html = `
      <html>
        <head><title>Frontend Developer - Beta Corp</title></head>
        <body><p>Job description here.</p></body>
      </html>`;
    expect(parse(html).title).toBe('Frontend Developer - Beta Corp');
  });

  it('falls back to og:title when h1 and title are absent', () => {
    const html = `
      <html>
        <head><meta property="og:title" content="Staff Engineer at Gamma"></head>
        <body></body>
      </html>`;
    expect(parse(html).title).toBe('Staff Engineer at Gamma');
  });

  it('returns undefined title for an empty page', () => {
    expect(parse('<html><body></body></html>').title).toBeUndefined();
  });
});

// ── Unit tests — company + description extraction ─────────────────────────────

describe('genericHandler.parseDetailPage — company + description', () => {
  it('surfaces company + description from JSON-LD JobPosting', () => {
    const html = `
      <html><body>
        <h1>Senior React Engineer</h1>
        <script type="application/ld+json">
          {"@type":"JobPosting","title":"Senior React Engineer",
           "hiringOrganization":{"name":"Acme Corp"},
           "description":"<p>We are hiring a React engineer to build our design system.</p>"}
        </script>
      </body></html>`;
    const { company, description } = parse(html);
    expect(company).toBe('Acme Corp');
    expect(description).toBe('We are hiring a React engineer to build our design system.');
  });

  it('falls back to a description DOM selector when no JSON-LD is present', () => {
    const html = `
      <html><body>
        <h1>Frontend Developer</h1>
        <div class="job-description">Build delightful UIs with React and TypeScript across the stack.</div>
      </body></html>`;
    const { description } = parse(html);
    expect(description).toContain('Build delightful UIs');
  });

  it('leaves company + description undefined when neither is present', () => {
    const { company, description } = parse('<html><body><h1>Engineer</h1></body></html>');
    expect(company).toBeUndefined();
    expect(description).toBeUndefined();
  });
});

// ── Unit tests — date extraction ─────────────────────────────────────────────

describe('genericHandler.parseDetailPage — date extraction', () => {
  it('extracts datePosted from JSON-LD JobPosting', () => {
    const html = `
      <html><body>
        <script type="application/ld+json">
          {"@type":"JobPosting","title":"Engineer","datePosted":"2025-05-01"}
        </script>
      </body></html>`;
    expect(parse(html).date).toBe('2025-05-01');
  });

  it('extracts datePosted from JSON-LD @graph array', () => {
    const html = `
      <html><body>
        <script type="application/ld+json">
          {"@graph":[{"@type":"WebPage"},{"@type":"JobPosting","datePosted":"2025-04-15"}]}
        </script>
      </body></html>`;
    expect(parse(html).date).toBe('2025-04-15');
  });

  it('extracts datePosted from a JSON-LD array of items', () => {
    const html = `
      <html><body>
        <script type="application/ld+json">
          [{"@type":"Organization"},{"@type":"JobPosting","datePosted":"2025-03-10"}]
        </script>
      </body></html>`;
    expect(parse(html).date).toBe('2025-03-10');
  });

  it('reads a JobPosting wrapped under a "script:ld+json" key, as finn.no serves it', () => {
    const html = `
      <html><body>
        <script type="application/ld+json">
          {"script:ld+json":{"@type":"JobPosting","datePosted":"2026-10-16","hiringOrganization":{"name":"Acme AS"}}}
        </script>
      </body></html>`;
    expect(parse(html)).toMatchObject({ date: '2026-10-16', company: 'Acme AS' });
  });

  it('falls back to article:published_time meta tag', () => {
    const html = `
      <html>
        <head><meta property="article:published_time" content="2025-05-08T12:00:00Z"></head>
        <body><h1>Engineer</h1></body>
      </html>`;
    expect(parse(html).date).toBe('2025-05-08T12:00:00Z');
  });

  it('falls back to meta[name="date"]', () => {
    const html = `
      <html>
        <head><meta name="date" content="2025-04-20"></head>
        <body><h1>Engineer</h1></body>
      </html>`;
    expect(parse(html).date).toBe('2025-04-20');
  });

  it('falls back to meta[itemprop="datePosted"]', () => {
    const html = `
      <html>
        <head><meta itemprop="datePosted" content="2025-05-12"></head>
        <body></body>
      </html>`;
    expect(parse(html).date).toBe('2025-05-12');
  });

  it('extracts "N days ago" pattern from body text', () => {
    const html = `
      <html><body>
        <h1>React Developer</h1>
        <span>Posted 3 days ago</span>
      </body></html>`;
    expect(parse(html).date).toBe('3 days ago');
  });

  it('extracts "today" pattern from body text', () => {
    const html = `
      <html><body>
        <h1>Engineer</h1>
        <p>Posted: today</p>
      </body></html>`;
    expect(parse(html).date).toBe('today');
  });

  it('prefers JSON-LD over body text patterns', () => {
    const html = `
      <html><body>
        <script type="application/ld+json">
          {"@type":"JobPosting","datePosted":"2025-05-01"}
        </script>
        <span>Posted 10 days ago</span>
      </body></html>`;
    expect(parse(html).date).toBe('2025-05-01');
  });

  it('returns undefined date when nothing matches', () => {
    const html = `<html><body><h1>Engineer</h1><p>Great team.</p></body></html>`;
    expect(parse(html).date).toBeUndefined();
  });

  it('skips malformed JSON-LD without throwing', () => {
    const html = `
      <html><body>
        <script type="application/ld+json">{ invalid json }</script>
        <meta name="date" content="2025-05-10">
      </body></html>`;
    expect(parse(html).date).toBe('2025-05-10');
  });
});
