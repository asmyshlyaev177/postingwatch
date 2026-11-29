import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { SiteConfig } from '@postingwatch/core/types';
import {
  linkedinSearchHandler,
  linkedinPublicSearchHandler,
  extractJobLinksFromHtml,
} from '#src/handlers/linkedin.js';
import { parseDetailPageGeneric } from '#src/handlers/detail-page.js';
import { factsFromPage } from '#src/scraper.js';
import type { ExtractContext } from '#src/handlers/types.js';
import { interactiveExtractOf } from '#src/handlers/types.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('@postingwatch/core/config', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const handlerMod = await import('#src/handlers/linkedin.js');
  const locMod = await import('@postingwatch/core/location/location');
  return {
    handler: handlerMod.linkedinSearchHandler,
    locationExcluded: (loc: string | null) => locMod.placeExclusion(loc) === 'excluded',
  };
}

describe('linkedinSearchHandler.shouldSkipDetail', () => {
  it('skips jobs with 100+ applicants', () => {
    const html = fixture('linkedin-detail-too-many-applicants.html');
    expect(linkedinSearchHandler.shouldSkipDetail!(html)).toBe('183 applicants');
  });

  it('skips jobs with "over 100 people clicked apply"', () => {
    const html = `
      <html><body>
        <div>RemoteFull-time</div>
        <div>About the job</div>
        <p>Over 100 people clicked apply</p>
      </body></html>
    `;
    expect(linkedinSearchHandler.shouldSkipDetail!(html)).toBe('>100 clicked apply');
  });

  it('returns null for empty html', () => {
    expect(linkedinSearchHandler.shouldSkipDetail!('')).toBeNull();
  });

  it('does not skip when listing is reposted, even with 100+ applicants', () => {
    const html =
      '<span>Reposted 2 days ago</span>·<span>183 applicants</span>' + '<p>About the job</p>';
    expect(linkedinSearchHandler.shouldSkipDetail!(html)).toBeNull();
  });

  it('skips closed listings ("No longer accepting applications")', () => {
    const html =
      '<span>12 applicants</span>' +
      '<figcaption class="closed-job__flavor--closed">No longer accepting applications</figcaption>' +
      '<p>About the job</p>';
    expect(linkedinSearchHandler.shouldSkipDetail!(html)).toBe('closed');
  });

  it('skips closed listings even when reposted', () => {
    const html =
      '<span>Reposted 2 days ago</span>·<span>3 applicants</span>' +
      '<figcaption class="closed-job__flavor--closed">No longer accepting applications</figcaption>';
    expect(linkedinSearchHandler.shouldSkipDetail!(html)).toBe('closed');
  });

  it('skips when "100 applicants" text runs into the next element with no whitespace', () => {
    // LinkedIn's SPA renders sibling spans without separating whitespace, so
    // cheerio.text() concatenates them: "Over 100 applicantsNo response insights".
    // The applicants-count regex must still match in that case.
    const html =
      '<span>New York, NY</span>·<span>3 weeks ago</span>·<span>Over 100 applicants</span>' +
      '<p>No response insights available yet</p>';
    expect(linkedinSearchHandler.shouldSkipDetail!(html)).toBe('>100 applicants');
  });
});

describe('linkedinSearchHandler.parseWorkTypes', () => {
  it('detects on-site from fixture', () => {
    const html = fixture('linkedin-detail-on-site.html');
    expect(linkedinSearchHandler.parseWorkTypes!(html)).toEqual(['on-site']);
  });

  it('detects remote from fixture', () => {
    const html = fixture('linkedin-detail-remote-ok.html');
    expect(linkedinSearchHandler.parseWorkTypes!(html)).toEqual(['remote']);
  });

  // Real SDUI pages captured from Opera — each has hashed CSS classes and no <h1>.
  it('detects remote from real SDUI page (job 4771783933)', () => {
    expect(linkedinSearchHandler.parseWorkTypes!(fixture('linkedin-detail-remote.html'))).toEqual([
      'remote',
    ]);
  });

  it('detects hybrid from real SDUI page (job 1646834710)', () => {
    expect(linkedinSearchHandler.parseWorkTypes!(fixture('linkedin-detail-hybrid.html'))).toEqual([
      'hybrid',
    ]);
  });

  it('detects on-site from real SDUI page (job 2295935828 Topaz Cove)', () => {
    expect(
      linkedinSearchHandler.parseWorkTypes!(fixture('linkedin-detail-on-site-real.html')),
    ).toEqual(['on-site']);
  });

  it('detects hybrid from camelCase-joined text', () => {
    const html = `
      <html><body>
        <h1>Senior Engineer</h1>
        <span>HybridFull-time</span>
        <div>About the job</div>
        <p>Join our team.</p>
      </body></html>
    `;
    expect(linkedinSearchHandler.parseWorkTypes!(html)).toEqual(['hybrid']);
  });

  it('detects remote from SDUI plain-text badge (no class selector)', () => {
    // SDUI layout renders work type as unstyled text without stable class names.
    const html = `
      <html><body>
        <h1>Senior Engineer</h1>
        <p>Acme Corp</p>
        <p>United States · 2 days ago · 12 applicants</p>
        <span>Remote Full-time</span>
        <div data-sdui-component="com.linkedin.sdui.generated.jobseeker.dsl.impl.aboutTheJob">
          About the job<p>We build great things.</p>
        </div>
      </body></html>
    `;
    expect(linkedinSearchHandler.parseWorkTypes!(html)).toEqual(['remote']);
  });

  // Job 4493291685, 2026-11-22: the guest page shows no badge, and its "similar jobs" sidebar
  // listed "REMOTE - Engineer II", which the leaf scan took for this posting's arrangement.
  it('reads no work type off a similar job below the description (guest page)', () => {
    const html = fixture('linkedin-detail-guest-similar-remote.html');
    expect(html).toContain('REMOTE - Engineer II');
    expect(linkedinSearchHandler.parseWorkTypes!(html)).toEqual([]);
  });

  it('reads the badge above the description, not a title below it', () => {
    const html = `
      <html><body>
        <div><span>Hybrid</span></div>
        <div class="description__text">${'A role. '.repeat(20)}</div>
        <ul><li><a><span>Remote - Engineer II</span></a></li></ul>
      </body></html>
    `;
    expect(linkedinSearchHandler.parseWorkTypes!(html)).toEqual(['hybrid']);
  });

  it('returns null when no work type is present', () => {
    const html = `<html><body><p>Full-time position in Berlin.</p></body></html>`;
    expect(linkedinSearchHandler.parseWorkTypes!(html)).toEqual([]);
  });

  it('workTypeSkipUnknown is true', () => {
    expect(linkedinSearchHandler.workTypeSkipUnknown).toBe(true);
  });
});

describe('linkedinSearchHandler.parseDetailPage description', () => {
  const p = (html: string) => linkedinSearchHandler.parseDetailPage!(html, '');

  it('extracts description from data-sdui-component aboutTheJob (SDUI primary)', () => {
    const html = `
      <html><body>
        <div data-sdui-component="com.linkedin.sdui.generated.jobseeker.dsl.impl.aboutTheJob">
          About the job
          <p>We are looking for a talented engineer to join our fully remote team and build scalable systems.</p>
        </div>
      </body></html>
    `;
    expect(p(html).description).toContain('talented engineer');
  });

  // The whole posting is in the page, clamped by CSS behind a "… more" button, which
  // ended every SDUI description and made a whole posting read as a cut one.
  it('reads the whole SDUI posting, without its "… more" button', () => {
    const SDUI = [
      'linkedin-detail-remote.html',
      'linkedin-detail-remote2.html',
      'linkedin-detail-hybrid.html',
      'linkedin-detail-on-site-real.html',
      'linkedin-detail-onsite-candidate.html',
    ];
    for (const name of SDUI) {
      expect.soft(p(fixture(name)).description, name).not.toContain('… more');
    }
    expect(p(fixture('linkedin-detail-remote.html')).description).toMatch(
      /results are available at Ashby, Covey\.$/,
    );
  });

  it('reads only the description when its block carries no key, by its text box', () => {
    const html = `
      <html><body>
        <div id="workspace">
          <p>Senior Engineer · Remote · 2 days ago</p>
          <div><div><h2>About the job</h2></div>
            <p><span data-testid="expandable-text-box">We are seeking an experienced developer to lead our platform engineering efforts.</span></p></div>
          <div><h2>About the company</h2>
            <p><span data-testid="expandable-text-box">Our new Vilnius office opened this week, and we are hiring there too.</span></p></div>
        </div>
      </body></html>
    `;
    const { description } = p(html);
    expect(description).toContain('platform engineering');
    expect(description).not.toContain('Senior Engineer');
    expect(description).not.toContain('Vilnius office');
  });

  it('falls back to #workspace when SDUI selector absent', () => {
    const html = `
      <html><body>
        <div id="workspace">
          <p>Senior Engineer · Remote · 2 days ago</p>
          <p>We are seeking an experienced developer to lead our platform engineering efforts across multiple cloud environments.</p>
        </div>
      </body></html>
    `;
    expect(p(html).description).toContain('platform engineering');
  });

  it('falls back to old class selectors when newer selectors absent', () => {
    const html = `
      <html><body>
        <div class="jobs-description-content__text">
          <p>Build and maintain large-scale distributed systems with a focus on reliability and performance metrics.</p>
        </div>
      </body></html>
    `;
    expect(p(html).description).toContain('distributed systems');
  });
});

describe('linkedinSearchHandler.parseDetailPage', () => {
  it('extracts date from the job card matching the URL job ID', () => {
    const html = fixture('linkedin-detail-with-date.html');
    // Job 11111 should return "Posted 3 days ago"; other cards are ignored.
    const result = linkedinSearchHandler.parseDetailPage!(
      html,
      'https://www.linkedin.com/jobs/view/11111/',
    );
    expect(result.date).toBe('Posted 3 days ago');
  });

  it('ignores other job cards when URL scopes to a specific job', () => {
    const html = fixture('linkedin-detail-with-date.html');
    // Job 99999 has "Posted 2 weeks ago"; should not see job 11111's date.
    const result = linkedinSearchHandler.parseDetailPage!(
      html,
      'https://www.linkedin.com/jobs/view/99999/',
    );
    expect(result.date).toBe('Posted 2 weeks ago');
  });

  it('returns empty when no URL is provided', () => {
    const html = fixture('linkedin-detail-with-date.html');
    expect(linkedinSearchHandler.parseDetailPage!(html).date).toBeUndefined();
  });

  it('returns empty object for empty html', () => {
    const result = linkedinSearchHandler.parseDetailPage!(
      '',
      'https://www.linkedin.com/jobs/view/11111/',
    );
    expect(result.date).toBeUndefined();
  });

  it('extracts bare "N weeks ago" from a hashed-class span (standalone detail page)', () => {
    // The standalone /jobs/view/<id>/ page renders the date in a hashed-class
    // <span> with no "Posted" prefix and no /jobs/view/<id>/ anchor to scope to.
    const html = `
      <html><body>
        <span class="_98cb9b8f">New York, NY</span>
        <span class="d9d6e9c0">·</span>
        <span class="_98cb9b8f">3 weeks ago</span>
        <span class="d9d6e9c0">·</span>
        <span class="_98cb9b8f">Over 100 applicants</span>
      </body></html>
    `;
    expect(
      linkedinSearchHandler.parseDetailPage!(html, 'https://www.linkedin.com/jobs/view/4405872629/')
        .date,
    ).toBe('3 weeks ago');
  });
});

describe('linkedinSearchHandler.parseDetailPage title/company', () => {
  const URL = 'https://www.linkedin.com/jobs/view/4381209088/';
  const p = (title: string) =>
    linkedinSearchHandler.parseDetailPage!(
      `<html><head><title>${title}</title></head><body></body></html>`,
      URL,
    );

  // Guest pages dropped their JSON-LD, so <title> is the only structured source
  // of title/company left on them.
  it('parses the guest "Title at Company — Location" format', () => {
    const r = p('Frontend Engineer at Ivory Otter — London Area, United Kingdom | LinkedIn Jobs');
    expect(r.title).toBe('Frontend Engineer');
    expect(r.company).toBe('Ivory Otter');
  });

  it('parses the guest format with no location segment', () => {
    const r = p('Staff Platform Engineer at Vercel | LinkedIn Jobs');
    expect(r.title).toBe('Staff Platform Engineer');
    expect(r.company).toBe('Vercel');
  });

  it('still parses the older "Company hiring Title in Location" format', () => {
    const r = p('Hazel Heron d.o.o. hiring Frontend Developer in Bar, Montenegro | LinkedIn');
    expect(r.title).toBe('Frontend Developer');
    expect(r.company).toBe('Hazel Heron d.o.o.');
  });

  it('still parses the browser "Title | Company | LinkedIn" format', () => {
    const r = p('Senior React Developer | Acme | LinkedIn');
    expect(r.title).toBe('Senior React Developer');
    expect(r.company).toBe('Acme');
  });

  // A posting by a hiring platform names no company anywhere but in the line under the apply
  // button, and the blacklist gate reads nothing from a missing name.
  it('reads the poster off the hiring line when <title> and JSON-LD name none', () => {
    const r = linkedinSearchHandler.parseDetailPage!(
      `<html><head><title>(3) Senior Frontend Engineer | LinkedIn</title></head>
       <body><p>Be among the first 25 applicants</p>
       <a href="/jobs/search/">See who Jobgether has hired for this role</a>
       <p>This position is listed on behalf of a partner company.</p></body></html>`,
      URL,
    );
    expect(r.company).toBe('Jobgether');
  });

  it('takes the description from markup when no JSON-LD is present', () => {
    const body =
      'We are hiring a frontend engineer to build our onboarding funnel and design system.';
    const r = linkedinSearchHandler.parseDetailPage!(
      `<html><head><title>Frontend Engineer at Ivory Otter — London | LinkedIn Jobs</title></head>
       <body><div class="show-more-less-html__markup">${body}</div></body></html>`,
      URL,
    );
    expect(r.description).toBe(body);
  });
});

// The guest page's header, cut from saved pages (jobs 4477238009 and 4477242647, 2026-10-11)
// with the names swapped. It ships no JSON-LD, and the fetcher opens it at the slug URL the
// search card links, so the id is not right after /jobs/view/.
describe('linkedinPublicSearchHandler guest posting company', () => {
  const site: SiteConfig = {
    key: 'linkedin',
    name: 'www.linkedin.com',
    url: 'https://www.linkedin.com/jobs/search/',
    enabled: true,
  };
  const guestPage = (head: string, orgName: string, place: string, posted: string) => `
    <html><head><title>${head}</title><meta property="og:title" content="${head}"></head><body>
    <div class="sub-nav-cta__sub-text-container">${orgName}<span class="sub-nav-cta__meta-text">${place}</span></div>
    <h1 class="top-card-layout__title topcard__title">Frontend Developer</h1>
    <h4 class="top-card-layout__second-subline">
      <div class="topcard__flavor-row">
        <span class="topcard__flavor"> ${orgName} </span>
        <span class="topcard__flavor topcard__flavor--bullet"> ${place} </span>
      </div>
      <div class="topcard__flavor-row">
        <span class="posted-time-ago__text topcard__flavor--metadata"> ${posted} </span>
        <span class="num-applicants__caption topcard__flavor--metadata topcard__flavor--bullet"> 103 applicants </span>
      </div>
    </h4>
    <div class="show-more-less-html__markup">Build our onboarding funnel and design system in React.</div>
    <ul class="similar-jobs__list"><li><div class="base-search-card__info">
      <h4 class="base-search-card__subtitle"><a href="https://www.linkedin.com/company/other-co?trk=public_jobs_similar-jobs_main-jobs-card-subtitle">Other Co</a></h4>
    </div></li></ul>
    </body></html>`;
  const factsOf = (url: string, html: string) =>
    factsFromPage(
      site,
      url,
      'Frontend Developer',
      { title: 'Frontend Developer', date: '', resolvedUrl: url, html },
      linkedinPublicSearchHandler,
    );

  it('reads a company that has no LinkedIn page, so no /company/ link', () => {
    const url = 'https://in.linkedin.com/jobs/view/frontend-developer-4477238009';
    const html = guestPage(
      'Frontend Developer at Ivory Otter — Coimbatore, Tamil Nadu, India | LinkedIn Jobs',
      'Ivory Otter',
      'Coimbatore, Tamil Nadu, India',
      '19 hours ago',
    );
    const facts = factsOf(url, html);
    expect(facts.company, JSON.stringify(facts)).toBe('Ivory Otter');
    expect(facts.posted).toBe('19 hours ago');
  });

  it('reads the company off a localised page, whose <title> names it after "en"', () => {
    const url =
      'https://cl.linkedin.com/jobs/view/chief-javascript-full-stack-engineer-at-hazel-heron-4477242647';
    const org =
      '<a class="topcard__org-name-link topcard__flavor--black-link" href="https://www.linkedin.com/company/hazel-heron?trk=public_jobs_topcard-org-name"> Hazel Heron </a>';
    const html = guestPage(
      'Frontend Developer en Hazel Heron — Chile | Empleos de LinkedIn',
      org,
      'Chile',
      'Hace 11 horas',
    );
    const facts = factsOf(url, html);
    expect(facts.company, JSON.stringify(facts)).toBe('Hazel Heron');
  });
});

describe('extractJobLinksFromHtml', () => {
  // Only the canonical URL (country subdomain + slug) serves JobPosting JSON-LD,
  // so the card's own href must survive rather than being rebuilt from the id.
  it('keeps the canonical href and strips its tracking query', () => {
    const html = `<html><body>
      <div class="base-card" data-entity-urn="urn:li:jobPosting:9758579623">
        <a class="base-card__full-link"
           href="https://nz.linkedin.com/jobs/view/frontend-at-ember-beacon-9758579623?position=1&amp;refId=abc"></a>
      </div>
    </body></html>`;
    expect(extractJobLinksFromHtml(html)).toEqual([
      'https://nz.linkedin.com/jobs/view/frontend-at-ember-beacon-9758579623',
    ]);
  });

  it('falls back to a bare-id URL for a card with no anchor', () => {
    const html = `<html><body>
      <div class="base-card" data-entity-urn="urn:li:jobPosting:9758579623"></div>
    </body></html>`;
    expect(extractJobLinksFromHtml(html)).toEqual([
      'https://www.linkedin.com/jobs/view/9758579623/',
    ]);
  });

  it('does not emit the same job twice when the urn and anchor agree', () => {
    const html = fixture('linkedin-guest-search.html');
    const links = extractJobLinksFromHtml(html);
    expect(links.length).toBeGreaterThan(5);
    expect(new Set(links).size).toBe(links.length);
    // Real guest markup links country subdomains, never www.
    expect(
      links.every((l) => /^https:\/\/[a-z]{2,3}\.linkedin\.com\/jobs\/view\/.+-\d+$/.test(l)),
    ).toBe(true);
  });
});

describe('parseDetailPageGeneric', () => {
  it('extracts datePosted from JSON-LD', () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
          {"@type":"JobPosting","datePosted":"2026-05-10","title":"Dev"}
        </script>
      </head><body></body></html>
    `;
    expect(parseDetailPageGeneric(html).date).toBe('2026-05-10');
  });

  it('returns undefined when no date markup is present', () => {
    const html = `<html><body><p>No date info here.</p></body></html>`;
    expect(parseDetailPageGeneric(html).date).toBeUndefined();
  });

  it('returns empty object for empty html', () => {
    expect(parseDetailPageGeneric('').date).toBeUndefined();
  });
});

describe('linkedinSearchHandler.parseLocation', () => {
  const p = (html: string) => linkedinSearchHandler.parseLocation!(html);

  it('reads location from SDUI · separator paragraph', () => {
    // SDUI layout: <p> whose own text contains ·; first non-date span is location.
    const html = `
      <html><body>
        <p>·<span>Georgia</span><span> </span><span>1 week ago</span></p>
      </body></html>
    `;
    expect(p(html)).toBe('Georgia');
  });

  it('skips date spans and returns the location span', () => {
    const html = `
      <html><body>
        <p>·<span>3 days ago</span><span>United States</span></p>
      </body></html>
    `;
    expect(p(html)).toBe('United States');
  });

  it('reads the unified top-card bullet (old layout fallback)', () => {
    const html = `<div class="job-details-jobs-unified-top-card__bullet">San Francisco Bay Area, CA</div>`;
    expect(p(html)).toBe('San Francisco Bay Area, CA');
  });

  it('falls back to the legacy topcard__flavor--bullet', () => {
    const html = `<div class="topcard__flavor--bullet">London, United Kingdom</div>`;
    expect(p(html)).toBe('London, United Kingdom');
  });

  it('returns null on an empty page', () => {
    expect(p('<html></html>')).toBeNull();
  });
});

describe('linkedinSearchHandler location filtering', () => {
  it('excludes a Bangalore entry when EXCLUDED_LOCATIONS=india', async () => {
    const { handler, locationExcluded } = await withExcluded(['india']);
    const html = `<div class="job-details-jobs-unified-top-card__bullet">Bangalore, Karnataka, India</div>`;
    const loc = handler.parseLocation!(html);
    expect(locationExcluded(loc)).toBe(true);
  });

  it('keeps an SF entry when excluding india', async () => {
    const { handler, locationExcluded } = await withExcluded(['india']);
    const html = `<div class="job-details-jobs-unified-top-card__bullet">San Francisco Bay Area, CA</div>`;
    const loc = handler.parseLocation!(html);
    expect(locationExcluded(loc)).toBe(false);
  });
});

// ── interactiveExtract pagination ─────────────────────────────────────────────

function makeCtx(
  cardCounts: number[],
  pageButtonExists = true,
): {
  ctx: ExtractContext;
  calls: { humanClick: string[]; waitFor: string[]; evaluate: string[] };
} {
  const calls = {
    humanClick: [] as string[],
    waitFor: [] as string[],
    evaluate: [] as string[],
  };
  let countIdx = 0;
  const ctx: ExtractContext = {
    evaluate: vi.fn(async (expr: string) => {
      calls.evaluate.push(expr.slice(0, 80));
      // querySelectorAll("[aria-label^='Dismiss']").length → return the configured per-call sequence
      if (expr.includes('Dismiss ') && expr.includes('.length')) {
        const v = cardCounts[countIdx] ?? 0;
        countIdx++;
        return v;
      }
      // currentJobId — irrelevant in this test
      if (expr.includes('currentJobId')) return null;
      // page snippet
      if (expr.includes('innerText')) return '';
      return null;
    }),
    sleep: vi.fn().mockResolvedValue(undefined),
    waitMs: 0,
    type: vi.fn(),
    click: vi.fn(),
    waitFor: vi.fn(async (selector: string) => {
      calls.waitFor.push(selector);
      return pageButtonExists;
    }),
    humanScroll: vi.fn().mockResolvedValue(undefined),
    humanClick: vi.fn(async (selector: string) => {
      calls.humanClick.push(selector);
      return true;
    }),
    alertChallenge: vi.fn().mockResolvedValue(undefined),
    withSoundOn: <T>(wait: () => Promise<T>) => wait(),
    readRedirect: async () => null,
  };
  return { ctx, calls };
}

describe('linkedinSearchHandler.interactiveExtract pagination', () => {
  it('clicks the "Page 2" pagination button after exhausting page 1', async () => {
    // 0 cards on both pages → harvest exits fast without dismissing anything.
    // Counts pattern: [initial-poll-page1, post-scroll-page1, initial-poll-page2, post-scroll-page2]
    // The poll loop returns the count up to 20 times, so we just return 0 each
    // time and let it bail; that means each page contributes 21 reads (20 poll
    // attempts + 1 post-scroll). Returning 0 for everything beyond cardCounts.
    const { ctx, calls } = makeCtx([]);
    await interactiveExtractOf(linkedinSearchHandler)!(ctx);

    expect(calls.waitFor).toContain('button[aria-label="Page 2"]');
    // The button is clicked when present.
    expect(calls.humanClick).toContain('button[aria-label="Page 2"]');
  });

  it('does not throw when the "Page 2" button never appears', async () => {
    const { ctx, calls } = makeCtx([], /* pageButtonExists */ false);
    await expect(interactiveExtractOf(linkedinSearchHandler)!(ctx)).resolves.toEqual([]);
    // It tried to wait for the button but never clicked it.
    expect(calls.waitFor).toContain('button[aria-label="Page 2"]');
    expect(calls.humanClick).not.toContain('button[aria-label="Page 2"]');
  });

  it('harvests job cards on page 2 after clicking the pagination button', async () => {
    // Two cards per page; jobIds differ so we can prove page 2 was scanned.
    let onPage2 = false;
    let p1Counter = 0;
    let p2Counter = 0;
    const ctx: ExtractContext = {
      evaluate: vi.fn(async (expr: string) => {
        // Check flatMap first — the flatMap expression also contains "Dismiss" and ".length",
        // so the count check must not run for it.
        if (expr.includes('flatMap')) {
          if (onPage2) return { ids: [`p2-${++p2Counter}`, `p2-${++p2Counter}`], debugSamples: [] };
          return { ids: [`p1-${++p1Counter}`, `p1-${++p1Counter}`], debugSamples: [] };
        }
        if (expr.includes('Dismiss ') && expr.includes('.length')) return 2;
        return null;
      }),
      sleep: vi.fn().mockResolvedValue(undefined),
      waitMs: 0,
      type: vi.fn(),
      click: vi.fn(),
      waitFor: vi.fn().mockResolvedValue(true),
      humanScroll: vi.fn().mockResolvedValue(undefined),
      humanClick: vi.fn(async (selector: string) => {
        if (selector === 'button[aria-label="Page 2"]') onPage2 = true;
        return true;
      }),
      alertChallenge: vi.fn().mockResolvedValue(undefined),
      withSoundOn: <T>(wait: () => Promise<T>) => wait(),
      readRedirect: async () => null,
    };

    const urls = await interactiveExtractOf(linkedinSearchHandler)!(ctx);
    // Two distinct jobIds harvested on each page → 4 total.
    expect(urls.sort()).toEqual([
      'https://www.linkedin.com/jobs/view/p1-1/',
      'https://www.linkedin.com/jobs/view/p1-2/',
      'https://www.linkedin.com/jobs/view/p2-1/',
      'https://www.linkedin.com/jobs/view/p2-2/',
    ]);
    expect(onPage2).toBe(true);
  });
});

describe('linkedinPublicSearchHandler.interactiveExtract scrolling', () => {
  /**
   * A guest search page holding `idsAfterPass[n]` ids once pass n's batch has landed
   * (0 = landing); a batch shows up on the `batchAfterReads`-th look after its click.
   */
  function guestPage(idsAfterPass: number[], batchAfterReads = 1) {
    let pass = 0;
    let readsSinceClick = 0;
    const passes = { count: 0 };
    const slept: number[] = [];
    const idsNow = () => {
      const landed = readsSinceClick >= batchAfterReads ? pass : pass - 1;
      return idsAfterPass[Math.min(Math.max(landed, 0), idsAfterPass.length - 1)];
    };
    const ctx: ExtractContext = {
      evaluate: vi.fn(async (expr: string) => {
        if (expr.includes('a[href*="/jobs/view/"]')) {
          readsSinceClick++;
          return Array.from({ length: idsNow() }, (_, i) => [
            `${i}`,
            `https://www.linkedin.com/jobs/view/${i}`,
          ]);
        }
        if (expr.includes('see more jobs')) {
          pass++;
          passes.count++;
          readsSinceClick = 0;
          return false;
        }
        if (expr.includes('outerHTML')) return '<html><body></body></html>';
        return null;
      }),
      sleep: vi.fn(async (ms: number) => void slept.push(ms)),
      waitMs: 0,
      type: vi.fn(),
      click: vi.fn(),
      waitFor: vi.fn().mockResolvedValue(true),
      humanScroll: vi.fn(),
      humanClick: vi.fn(),
      alertChallenge: vi.fn(),
      withSoundOn: <T>(wait: () => Promise<T>) => wait(),
      readRedirect: async () => null,
    };
    return { ctx, passes, slept };
  }
  const extract = (ctx: ExtractContext) => interactiveExtractOf(linkedinPublicSearchHandler)!(ctx);

  // The throttled guest bounced to the homepage scrolled five passes (~20 s) for nothing.
  it('stops after one pass when the page has no job list at all', async () => {
    const { ctx, passes } = guestPage([0]);
    expect(await extract(ctx)).toEqual([]);
    expect(passes.count).toBe(1);
  });

  it('keeps scrolling when the first pass brings the list in', async () => {
    const { ctx, passes } = guestPage([0, 2, 4]);
    expect(await extract(ctx)).toHaveLength(4);
    expect(passes.count).toBeGreaterThan(2);
  });

  it('still waits out five flat passes on a list that stopped growing', async () => {
    const { ctx, passes } = guestPage([60]);
    expect(await extract(ctx)).toHaveLength(60);
    expect(passes.count).toBe(5);
  });

  it('reads up to 160 jobs and stops there', async () => {
    const { ctx, passes } = guestPage(Array.from({ length: 20 }, (_, i) => 60 + 10 * i));
    expect(await extract(ctx)).toHaveLength(160);
    expect(passes.count).toBe(10);
  });

  // Every draw at its midpoint: five scroll steps of 200 ms, looks 350 ms apart, a batch
  // wait capped at 3750 ms, and no longer look (drawn only under 0.15).
  describe('with every random draw at its midpoint', () => {
    beforeEach(() => void vi.spyOn(Math, 'random').mockReturnValue(0.5));
    afterEach(() => vi.restoreAllMocks());
    const SCROLL_MS = 5 * 200;

    // The fixed wait it replaced slept 4200 ms per pass at the same draw.
    it('moves on as soon as the batch it asked for lands', async () => {
      const { ctx, slept } = guestPage([60, 160], 3);
      await extract(ctx);
      expect(slept.reduce((a, b) => a + b, 0)).toBe(SCROLL_MS + 2 * 350);
    });

    it('gives up on a batch that never lands once its wait runs out', async () => {
      const { ctx, slept } = guestPage([60]);
      await extract(ctx);
      const perPass = slept.reduce((a, b) => a + b, 0) / 5;
      expect(perPass).toBe(SCROLL_MS + Math.ceil(3750 / 350) * 350);
    });
  });
});

describe('linkedinSearchHandler.waitForDetailContent', () => {
  it('returns immediately once <main> exceeds the threshold', async () => {
    const handler = linkedinSearchHandler;
    expect(handler.waitForDetailContent).toBeDefined();

    // Simulate hydration: chrome-only first 2 <main> polls, then full description.
    // Key off the expression so added evaluate calls (modal dismissal, show-more)
    // don't perturb the count.
    let lenPolls = 0;
    const evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("querySelector('main')")) {
        lenPolls += 1;
        return lenPolls < 3 ? 800 : 5200;
      }
      return undefined;
    });

    const start = Date.now();
    await handler.waitForDetailContent!(evaluate);
    const elapsed = Date.now() - start;

    expect(lenPolls).toBe(3);
    expect(elapsed).toBeLessThan(2000);
    expect(evaluate.mock.calls.some((c) => String(c[0]).includes("querySelector('main')"))).toBe(
      true,
    );
  });

  it('gives up after timeout when content never appears', async () => {
    const handler = linkedinSearchHandler;
    const evaluate = vi.fn(async () => 500);

    vi.useFakeTimers();
    try {
      const p = handler.waitForDetailContent!(evaluate);
      // Advance well past the 12s deadline.
      await vi.advanceTimersByTimeAsync(13_000);
      await p;
    } finally {
      vi.useRealTimers();
    }

    // Should have polled multiple times without throwing.
    expect(evaluate.mock.calls.length).toBeGreaterThan(5);
  });

  it('does not return for chrome-only content (the real-world bug)', async () => {
    const handler = linkedinSearchHandler;
    // 1300 chars is the typical chrome-only length observed in the wild.
    const evaluate = vi.fn(async () => 1300);

    vi.useFakeTimers();
    let resolved = false;
    try {
      handler.waitForDetailContent!(evaluate).then(() => {
        resolved = true;
      });
      // After 2s the hook should still be polling, not returned.
      await vi.advanceTimersByTimeAsync(2_000);
      expect(resolved).toBe(false);
      // Drain the rest of the deadline so the test cleans up.
      await vi.advanceTimersByTimeAsync(11_000);
    } finally {
      vi.useRealTimers();
    }
  });
});
