// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { CLOSED_SKIP_REASON } from '@postingwatch/api/contract';
import type { JobFacts } from '@postingwatch/api/contract';
import { missingFields, openJobId, readOpenJob } from '#src/scripts/pane.js';
import { BODY, keyedJobPageBody, keyedPane, keyedPaneBody, textBoxPane } from './keyed-pane.js';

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

const SDUI_ABOUT =
  'data-sdui-component="com.linkedin.sdui.generated.jobseeker.dsl.impl.aboutTheJob"';

/** A minimal pane: the title's link to the posting, a meta line, a badge, and the description. */
const pane = (
  id: string,
  meta: string,
  body: string,
  about = SDUI_ABOUT,
) => `<!doctype html><html><head>
  <title>Frontend Engineer | Acme | LinkedIn</title></head><body>
  <ul><li componentkey="job-card-component-ref-${id}">Frontend Engineer Acme</li></ul>
  <div id="pane">
    <a href="https://www.linkedin.com/company/acme/">Acme 12,345 followers</a>
    <h2><a href="https://www.linkedin.com/jobs/view/${id}/?trackingId=x">Frontend Engineer</a></h2>
    <p><span>Berlin, Germany</span>·<span>${meta}</span></p>
    <ul><li>Remote</li><li>Full-time</li></ul>
    <div ${about}>
      <h2>About the job</h2><p>${body}</p>
    </div>
  </div></body></html>`;

const VIEW = 'https://www.linkedin.com/jobs/view/';
const SEARCH = 'https://www.linkedin.com/jobs/search-results/';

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
  it("sends the text without the hiring team's names, which LinkedIn lists above the description", () => {
    const sidebar =
      '<div><p>People you can reach out to</p><p>Meet the hiring team</p><p>Alice Doe</p><p>• 2nd</p><p>Talent Partner at Acme</p><p>Job poster</p><button>Message</button></div>';
    const html = pane('42', 'Reposted 2 hours ago', BODY).replace(
      `<div ${SDUI_ABOUT}>`,
      `${sidebar}<div ${SDUI_ABOUT}>`,
    );
    const facts = readOpenJob(page(html), `${VIEW}42/`);
    expect(facts?.text).toMatch(/Frontend Engineer[\s\S]*About the job\nWe build dashboards/);
    expect(facts?.text).not.toMatch(/People you can reach out to|Alice Doe|Job poster/);
  });

  // No line reads "About the job" to end the sidebar's cut, so a cut over the whole text would take the description.
  it('keeps the description whole when its heading is not exactly "About the job"', () => {
    const sidebar =
      '<div><p>People you can reach out to</p><p>Meet the hiring team</p><p>Alice Doe</p><p>• 2nd</p><button>Message</button></div>';
    const html = pane('42', 'Reposted 2 hours ago', BODY)
      .replace(`<div ${SDUI_ABOUT}>`, `${sidebar}<div ${SDUI_ABOUT}>`)
      .replace('<h2>About the job</h2>', '<h2>About the job at Acme</h2>');
    const facts = readOpenJob(page(html), `${VIEW}42/`);
    expect(facts?.text).toMatch(
      /Frontend Engineer[\s\S]*About the job at Acme\nWe build dashboards/,
    );
    expect(facts?.text).not.toMatch(/People you can reach out to|Alice Doe/);
  });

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
    // The saved page holds the sidebar, with a fake name.
    expect(facts?.text).not.toMatch(/Grace Petrov|People you can reach out to/);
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

  it('reads a posting in the layout keyed by the posting id', () => {
    const facts = readOpenJob(page(keyedPane('4000000042')), `${SEARCH}?currentJobId=4000000042`);
    expect(facts).toMatchObject({
      url: `${VIEW}4000000042/`,
      title: 'Founding Engineer',
      company: 'Acme',
      location: 'Warsaw, Mazowieckie, Poland',
      posted: '4 hours ago',
      workTypes: ['hybrid'],
      skipReason: undefined,
    });
    expect(facts?.description).toMatch(/^We build dashboards in React and TypeScript\. We build/);
  });

  it('reads a posting page whose title is text and whose badges link to the posting', () => {
    const facts = readOpenJob(
      fixture('linkedin-detail-onsite-candidate.html'),
      `${VIEW}2011705860/`,
    );
    expect(facts).toMatchObject({
      title: 'Senior Software Engineer, Frontend',
      company: 'Garnet Lantern',
      location: 'Denver, CO',
      posted: 'Reposted 56 minutes ago',
      workTypes: ['hybrid'],
    });
    expect(missingFields(facts!)).toEqual([]);
  });

  // The page links to the posting from beside its description too, so a link alone is no header.
  it('reads the header of a keyed posting page, not the sections below the description', () => {
    const doc = page(
      `<title>Founding Engineer | Acme | LinkedIn</title>${keyedJobPageBody('4000000042')}`,
    );
    const facts = readOpenJob(doc, `${VIEW}4000000042/`);
    expect(facts).toMatchObject({
      title: 'Founding Engineer',
      company: 'Acme',
      location: 'Lithuania',
      posted: '11 hours ago',
      workTypes: ['hybrid'],
    });
  });

  // Seen 2026-12-14: the badges are the page's only links to itself, and some postings show them as text.
  it('finds a posting page that never links to itself by the blocks keyed with its id', () => {
    const body = keyedJobPageBody('4000000042')
      .replace(
        /<div><a href="https:\/\/www\.linkedin\.com\/jobs\/view\/4000000042\/">.*?<\/a><\/div>/g,
        '',
      )
      .replace(/<a href="https:\/\/www\.linkedin\.com\/jobs\/view\/4000000042\/">.*?<\/a>/g, '');
    const doc = page(`<title>Founding Engineer | Acme | LinkedIn</title>${body}`);
    expect(doc.querySelector('a[href*="/jobs/view/4000000042"]')).toBeNull();
    const facts = readOpenJob(doc, `${VIEW}4000000042/`);
    expect(facts).toMatchObject({
      url: `${VIEW}4000000042/`,
      title: 'Founding Engineer',
      company: 'Acme',
      location: 'Lithuania',
      posted: '11 hours ago',
      workTypes: ['on-site'],
    });
    expect(facts?.text).not.toMatch(/followers|Full Stack Developer|Globex/);
  });

  it('reads no posting from blocks keyed with another posting id', () => {
    const doc = page(
      `<title>Founding Engineer | Acme | LinkedIn</title>${keyedJobPageBody('4000000042')}`,
    );
    expect(readOpenJob(doc, `${VIEW}4000000043/`)).toBeNull();
  });

  // What follows the description is LinkedIn's: Premium, the company and its posts, more jobs.
  it('sends only the posting text, its header and description, from a search pane', () => {
    const facts = readOpenJob(page(keyedPane('4000000042')), `${SEARCH}?currentJobId=4000000042`);
    expect(facts?.text).toMatch(
      /Founding Engineer[\s\S]*Warsaw[\s\S]*Hybrid[\s\S]*We build dashboards/,
    );
    expect(facts?.text).not.toMatch(/Your profile and resume|About the company|followers/);
    // A button's label is the page's.
    expect(facts?.text).not.toMatch(/\bSave\b|… ?more/);
  });

  it('sends only the posting text from a posting page, and reads no applicants off more jobs', () => {
    const doc = page(
      `<title>Founding Engineer | Acme | LinkedIn</title>${keyedJobPageBody('4000000042')}`,
    );
    const facts = readOpenJob(doc, `${VIEW}4000000042/`);
    expect(facts?.text).toMatch(
      /Founding Engineer[\s\S]*Lithuania[\s\S]*Hybrid[\s\S]*We build dashboards/,
    );
    expect(facts?.text).not.toMatch(
      /Use AI|followers|interested|Full Stack Developer|Globex|Over 100/,
    );
    expect(facts?.text).not.toMatch(/Easy Apply|\bSave\b|… ?more/);
    // The empty block above the header leaves no blank line either.
    expect(facts?.text.split('\n')[0]).toBe('Acme');
    expect(facts?.skipReason).toBeUndefined();
  });

  it('leaves out a header field the page lacks rather than read one off another posting, and takes a posting without a badge as on-site', () => {
    const doc = page(
      `<title>Founding Engineer | Acme | LinkedIn</title>${keyedJobPageBody('4000000042')}`,
    );
    doc.querySelector('p strong')?.closest('p')?.remove();
    for (const badge of doc.querySelectorAll('a[href$="/4000000042/"] span span')) badge.remove();
    const facts = readOpenJob(doc, `${VIEW}4000000042/`);
    expect(facts?.description).toMatch(/^We build dashboards/);
    expect(facts?.location).toBeUndefined();
    expect(facts?.workTypes).toEqual(['on-site']);
  });

  // A signed-out page never shows the arrangement, so the on-site default would drop every posting
  // a Check New read under an expired session. Markers as seen on a guest /jobs/view/ page, 2026-11-05.
  it.each([
    '<a class="nav__button-secondary" data-tracking-control-name="public_jobs_nav-header-signin" href="https://www.linkedin.com/login">Sign in</a>',
    '<section class="top-card-layout"></section>',
  ])('states no work type on a signed-out page: %s', (marker) => {
    const html = pane('42', 'Reposted 2 hours ago', BODY)
      .replace('<ul><li>Remote</li><li>Full-time</li></ul>', '')
      .replace('<body>', `<body>${marker}`);
    const facts = readOpenJob(page(html), `${VIEW}42/`);
    expect(facts).toMatchObject({ title: 'Frontend Engineer', company: 'Acme' });
    expect(facts?.description).toMatch(/^We build dashboards/);
    expect(JSON.parse(JSON.stringify(facts))).not.toHaveProperty('workTypes');
  });

  // Above a search's pane sit the list's cards, each with a meta line of its own.
  it('never reads a header field off a list card on a search page', () => {
    const card = (n: number) =>
      `<li componentkey="job-card-component-ref-400000000${n}"><p><span>London</span>·<span>1 day ago</span></p></li>`;
    const doc = page(
      `<title>Founding Engineer | Acme | LinkedIn</title><main><div><ul>${card(1)}${card(2)}</ul>${keyedPaneBody('4000000042')}</div></main>`,
    );
    doc.querySelector('[data-testid="lazy-column"] p strong')?.closest('p')?.remove();
    const facts = readOpenJob(doc, `${SEARCH}?currentJobId=4000000042`);
    expect(facts?.description).toMatch(/^We build dashboards/);
    expect(facts?.location).toBeUndefined();
  });

  it('reads a posting whose description block carries no key, only its text box', () => {
    const facts = readOpenJob(page(textBoxPane('4000000042')), `${SEARCH}?currentJobId=4000000042`);
    expect(facts).toMatchObject({
      title: 'Founding Engineer',
      company: 'Acme',
      location: 'Warsaw, Mazowieckie, Poland',
      posted: '4 hours ago',
      workTypes: ['hybrid'],
    });
    expect(facts?.description).toMatch(/^We build dashboards in React and TypeScript\./);
    expect(facts?.text).not.toContain('Vilnius office');
  });

  it('waits while the keyed pane still shows the previous posting', () => {
    const doc = page(keyedPane('4000000042'));
    expect(readOpenJob(doc, `${SEARCH}?currentJobId=4000000043`)).toBeNull();
  });

  // A renamed prefix or suffix, another case, or another attribute LinkedIn has keyed it with.
  it.each([
    'componentkey="JobDetailsPage_AboutTheJob_4000000042"',
    'id="aboutTheJob-4000000042"',
    'data-sdui-component="com.linkedin.sdui.jobs.AboutTheJobSection"',
  ])('finds the description block keyed %s', (about) => {
    const doc = page(keyedPane('4000000042', about));
    const facts = readOpenJob(doc, `${SEARCH}?currentJobId=4000000042`);
    expect(facts?.description).toMatch(/^We build dashboards in React and TypeScript\./);
  });

  it.each([
    'class="jobs-description__text"',
    'class="jobs-box__html-content--stretch"',
    'class="description__text--rich"',
    'class="show-more-less-html__markup-v2"',
  ])('finds a classic or guest description by a renamed class token, %s', (about) => {
    const facts = readOpenJob(page(pane('9', '1 hour ago', BODY, about)), `${VIEW}9/`);
    expect(facts?.description).toMatch(/^We build dashboards in React and TypeScript\./);
  });

  it('passes over a short element keyed like the block, such as a prompt', () => {
    const doc = page(keyedPane('4000000042'));
    doc
      .querySelector('[componentkey="JobMatchRef_4000000042"]')
      ?.insertAdjacentHTML(
        'beforeend',
        '<a componentkey="JobDetailsPage_AboutTheJobPrompt_4000000042">About the job</a>',
      );
    const facts = readOpenJob(doc, `${SEARCH}?currentJobId=4000000042`);
    expect(facts?.description).toMatch(/^We build dashboards in React and TypeScript\./);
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

describe('missingFields', () => {
  it('names exactly the fields a read came back without, in a fixed order', () => {
    const whole = readOpenJob(page(keyedPane('4000000042')), `${SEARCH}?currentJobId=4000000042`)!;
    expect(missingFields(whole)).toEqual([]);
    // Each way a read comes back without one: no value, an empty or blank string.
    const blanks = {
      title: undefined,
      company: '',
      location: '  ',
      posted: undefined,
      description: '',
    };
    const fields = Object.keys(blanks) as (keyof typeof blanks)[];
    for (let mask = 1; mask < 1 << fields.length; mask++) {
      const blanked = fields.filter((_, bit) => mask & (1 << bit));
      const facts: JobFacts = { ...whole };
      for (const field of blanked) Object.assign(facts, { [field]: blanks[field] });
      expect(missingFields(facts)).toEqual(blanked);
    }
  });
});
