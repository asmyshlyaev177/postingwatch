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

// An Inertia root the way the server renders it: the page object JSON-encoded
// into the data-page attribute.
const inertiaPage = (props: Record<string, unknown>) =>
  `<div data-page="${JSON.stringify({ component: 'jobs/public/pages/JobDetailV2Page', props })
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')}"></div>`;

describe('workatastartupHandler.parseDetailPage', () => {
  it('reads company and description from the Inertia props, not the markup', () => {
    const { title, company, description } = workatastartupHandler.parseDetailPage!(
      fixture('workatastartup-detail.html'),
    );
    expect(title).toBe('Software Engineer at Copper Walrus');
    expect(company).toBe('Copper Walrus');
    expect(description).toMatch(
      /^San Francisco, CA, US · Full-time · US citizen\/visa only · Any \(new grads ok\)\n\n/,
    );
    // Blurb, role and stack together: the blurb alone let three non-engineering
    // postings pass (2026-09-22).
    expect(description).toContain('We are the backend for the med-legal industry');
    expect(description).toContain("We're hiring a full-stack generalist");
    expect(description).toMatch(/^- +Strong full-stack experience \(Python, Node, etc\.\)$/m);
    // The page no longer renders the stack; its data still carries it.
    expect(description).toContain('Infra: GCP, Firebase, Azure');
    // Other companies' openings sit on the page and must stay out of the posting.
    expect(description).not.toContain('Similar roles');
    expect(description).not.toContain('Umber Tundra');
  });

  it('leaves company and description unset on a page without Inertia data', () => {
    const html =
      '<title>Role at Acme | Y Combinator\'s Work at a Startup</title><div data-page="{not json"><h1>Role</h1></div>';
    expect(workatastartupHandler.parseDetailPage!(html)).toEqual({
      title: 'Role at Acme',
      company: undefined,
      date: undefined,
      description: undefined,
    });
  });
});

describe('workatastartupHandler.parseLocation / parseWorkTypes', () => {
  it('reads the posting location, never a skill chip', () => {
    // The skill chips sit where the location chip used to, so this read "Google Cloud".
    expect(workatastartupHandler.parseLocation!(fixture('workatastartup-detail.html'))).toBe(
      'San Francisco, CA, US',
    );
    expect(workatastartupHandler.parseWorkTypes!(fixture('workatastartup-detail.html'))).toEqual([
      'on-site',
    ]);
  });

  it('classifies location keywords', () => {
    const workTypes = (location: unknown) =>
      workatastartupHandler.parseWorkTypes!(inertiaPage({ job: { location } }));
    expect(workTypes('Remote (US; SG)')).toEqual(['remote']);
    expect(workTypes('Hybrid (Berlin)')).toEqual(['hybrid']);
    expect(workTypes('New York, NY')).toEqual(['on-site']);
    expect(workTypes(null)).toEqual([]);
    expect(workTypes('  ')).toEqual([]);
    expect(workatastartupHandler.parseWorkTypes!('<div></div>')).toEqual([]);
  });
});
