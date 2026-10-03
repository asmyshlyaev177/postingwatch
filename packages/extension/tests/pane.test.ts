// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { CLOSED_SKIP_REASON } from '@jobbot/api/contract';
import { openJobId, readOpenJob } from '#src/scripts/pane.js';

/** Real SDUI posting pages saved from the logged-in browser, shared with the fetcher's tests. */
const FIXTURES = path.join(import.meta.dirname, '../../fetcher/tests/fixtures');

function page(html: string): Document {
  document.open();
  document.write(html);
  document.close();
  return document;
}

const fixture = (name: string): Document =>
  page(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));

/** A minimal pane: the title's link to the posting, a meta line, a badge, and the description. */
const pane = (id: string, meta: string, body: string) => `<!doctype html><html><head>
  <title>Frontend Engineer | Acme | LinkedIn</title></head><body>
  <ul><li componentkey="job-card-component-ref-${id}">Frontend Engineer Acme</li></ul>
  <div id="pane">
    <a href="https://www.linkedin.com/company/acme/">Acme 12,345 followers</a>
    <h2><a href="https://www.linkedin.com/jobs/view/${id}/?trackingId=x">Frontend Engineer</a></h2>
    <p><span>Berlin, Germany</span>·<span>${meta}</span></p>
    <ul><li>Remote</li><li>Full-time</li></ul>
    <div data-sdui-component="com.linkedin.sdui.generated.jobseeker.dsl.impl.aboutTheJob">
      <h2>About the job</h2><p>${body}</p>
    </div>
  </div></body></html>`;

const BODY = 'We build dashboards in React and TypeScript. '.repeat(4);
const VIEW = 'https://www.linkedin.com/jobs/view/';

describe('openJobId', () => {
  it('reads the selected posting on a search and the posting page itself', () => {
    expect(
      openJobId('https://www.linkedin.com/jobs/search-results/?currentJobId=42&keywords=x'),
    ).toBe('42');
    expect(openJobId('https://www.linkedin.com/jobs/collections/recommended/?currentJobId=7')).toBe(
      '7',
    );
    expect(openJobId('https://www.linkedin.com/jobs/view/4771783933/?refId=a')).toBe('4771783933');
    expect(openJobId('https://www.linkedin.com/feed/')).toBeNull();
  });
});

describe('readOpenJob', () => {
  it('reads a hybrid SDUI posting: title, company, meta line, badge, description', () => {
    const facts = readOpenJob(fixture('linkedin-detail-hybrid.html'), `${VIEW}1646834710/`);
    expect(facts).toMatchObject({
      url: `${VIEW}1646834710/`,
      site: 'www.linkedin.com',
      title: 'Full Time for All Visa: UI React Developer',
      company: 'Visionary Innovative Technology Solutions LLC',
      location: 'Irving, TX',
      posted: 'Reposted 10 hours ago',
      workTypes: ['hybrid'],
    });
    // Markdown, from the body under the pane's own "About the job" heading, to its last
    // line: the "… more" button after it is the page's.
    expect(facts?.description).toMatch(/^\*\*Position: UI React developer\*\*\n\n\*\*Location/);
    expect(facts?.description).toMatch(/Consultant Technical Lead\.$/);
    // Reposted, so the applicant count is not held against it.
    expect(facts?.skipReason).toBeUndefined();
    // A line per block, as the pane lays it out.
    expect(facts?.text.split('\n')).toContain('Full Time for All Visa: UI React Developer');
  });

  it('reads a remote SDUI posting selected on a search page', () => {
    const facts = readOpenJob(
      fixture('linkedin-detail-remote.html'),
      'https://www.linkedin.com/jobs/search-results/?currentJobId=4771783933&keywords=react',
    );
    expect(facts).toMatchObject({
      url: `${VIEW}4771783933/`,
      workTypes: ['remote'],
      company: 'Juniper Grove',
    });
    expect(facts?.title).toBe('Back-End Engineer, AI | Growth');
  });

  it('waits while the pane still shows the previous posting', () => {
    const doc = fixture('linkedin-detail-remote.html');
    expect(readOpenJob(doc, `${VIEW}999/`)).toBeNull();
    expect(
      readOpenJob(doc, 'https://www.linkedin.com/jobs/search-results/?currentJobId=999'),
    ).toBeNull();
  });

  it('waits while the description has not rendered', () => {
    expect(readOpenJob(page(pane('1', '2 hours ago', '')), `${VIEW}1/`)).toBeNull();
  });

  it('carries the applicant cap the LinkedIn handler applies, and the tab title as fallback', () => {
    const facts = readOpenJob(page(pane('5', 'Over 100 applicants', BODY)), `${VIEW}5/`);
    expect(facts).toMatchObject({
      title: 'Frontend Engineer',
      company: 'Acme',
      location: 'Berlin, Germany',
      workTypes: ['remote'],
      skipReason: '>100 applicants',
    });
    expect(facts?.posted).toBeUndefined();
    expect(readOpenJob(page(pane('6', '3 days ago', BODY)), `${VIEW}6/`)).toMatchObject({
      posted: '3 days ago',
      skipReason: undefined,
    });
    expect(readOpenJob(page(pane('7', '142 applicants', BODY)), `${VIEW}7/`)?.skipReason).toBe(
      '142 applicants',
    );
  });

  // The API records a closure under this reason, so the two spellings must stay one.
  it('names a closed posting the way the API reads a closure', () => {
    const closed = page(pane('8', '1 hour ago', `No longer accepting applications ${BODY}`));
    expect(readOpenJob(closed, `${VIEW}8/`)?.skipReason).toBe(CLOSED_SKIP_REASON);
  });
});
