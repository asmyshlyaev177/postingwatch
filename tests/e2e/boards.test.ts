/**
 * Boards whose reads broke on real markup and timing, served from hosts that
 * resolve to the fixture server yet still pick the real handler: getHandler
 * matches on the URL, so arc.dev.localhost is arc.dev to it. The site-health
 * report is read the way the dashboard reads it, since that is what flagged them.
 */

import { describe, it, expect } from 'vitest';
import type { HandlerDrift, JobDetail } from '@postingwatch/api/contract';
import { fetchLog, healthOf, runFetch, useSuite } from './harness.js';
import { ARC_HOST, ARC_POSTINGS } from './scenarios/arc.js';
import { ASHBY_POSTINGS } from './scenarios/ashby.js';
import { driftPostings, resetDriftScenario, showDriftBatch } from './scenarios/drift.js';
import {
  INDEED_HOST,
  INDEED_SEARCHES,
  INDEED_WITHOUT_JSON_LD,
  indeedOverlap,
  resetIndeedScenario,
} from './scenarios/indeed.js';
import { googleSearchUrl, googleSiteUrl, resetGoogleScenario } from './scenarios/google.js';
import {
  REMOTEFIRSTJOBS_POSTED,
  REMOTEFIRSTJOBS_HOST,
  REMOTEFIRSTJOBS_POSTINGS,
} from './scenarios/remotefirstjobs.js';
import {
  ZIPRECRUITER_HOST,
  ZIPRECRUITER_POSTINGS,
  ZIPRECRUITER_SIDEBAR_POSTING,
} from './scenarios/ziprecruiter.js';

// The live place rules, so a board's parsed work type and place decide as in a real run.
const suite = useSuite(
  () => {
    resetIndeedScenario();
    resetGoogleScenario();
    resetDriftScenario();
  },
  { WORK_TYPES: 'remote,hybrid,on-site', ALLOWED_LOCATIONS: 'tbilisi,georgia' },
);

const at = (host: string, pathAndQuery: string) =>
  `http://${host}:${new URL(suite.server.url).port}${pathAndQuery}`;

describe('arc.dev, whose dashboard renders the posting after its shell', () => {
  // 2026-09-23: 31 of 42 postings were read as "Loading..." or the bare nav.
  it('reads every posting rather than the shell it shows first', async () => {
    const outcome = await runFetch(suite.api, [
      at(ARC_HOST, '/dashboard/d/global-remote-jobs/browse'),
    ]);

    expect(outcome.jobs.map((j) => j.title).sort()).toEqual(
      ARC_POSTINGS.map((p) => p.title).sort(),
    );
    const health = healthOf(outcome, ARC_HOST);
    expect(health.unloaded).toBe(0);
    expect(health.unparsed).toBe(0);
  });
});

describe('Ashby, which states the arrangement only in its rendered "Location Type" row', () => {
  // 2026-10-03: an on-site posting in Zürich passed. No work type was parsed, and
  // the place rules bind only a hybrid or on-site posting.
  it('drops on-site and hybrid postings outside the allowed places, keeps the rest', async () => {
    const { jobs } = await runFetch(suite.api, [`${suite.server.url}/ashby/jobs`]);
    const find = (p: { title: string }) => jobs.find((j) => j.title === p.title);

    // Every posting was read off the Ashby host, or the verdicts below say nothing.
    for (const p of Object.values(ASHBY_POSTINGS)) {
      expect(find(p)?.url, `${p.title} missing from ${JSON.stringify(jobs)}`).toContain(
        `/kestrel/${p.id}`,
      );
    }
    for (const p of [ASHBY_POSTINGS.onSiteAway, ASHBY_POSTINGS.hybridAway]) {
      const job = find(p);
      expect(job?.status, JSON.stringify(job)).toBe('dropped');
      expect(job?.reason).toBe('not-allowed-location');
    }
    expect(find(ASHBY_POSTINGS.onSiteHome)?.status).toBe('passed');
    expect(find(ASHBY_POSTINGS.remote)?.status).toBe('passed');
  });

  it('tells Georgia the country from the US state, as Ashby codes either', async () => {
    const { jobs } = await runFetch(suite.api, [`${suite.server.url}/ashby/jobs`]);
    const find = (p: { title: string }) => jobs.find((j) => j.title === p.title);

    const usState = find(ASHBY_POSTINGS.onSiteUsGeorgia);
    expect(usState?.status, JSON.stringify(usState)).toBe('dropped');
    expect(usState?.reason).toBe('not-allowed-location');
    // No Tbilisi lies in the US state, so the city outweighs the country Ashby wrote.
    expect(find(ASHBY_POSTINGS.onSiteHomeUsCoded)?.status).toBe('passed');
  });
});

describe('Indeed, whose searches all share the path /jobs', () => {
  // 2026-09-23: a second search adopted the first one's tab, both read the same
  // results, and the other search's postings were never fetched.
  it('reads each search in its own tab, and the description off the current markup', async () => {
    const outcome = await runFetch(
      suite.api,
      [
        at(INDEED_HOST, '/jobs?q=alpha'),
        // Between the two, so the second search starts while the first is loading. Plain HTML with
        // one posting: the React list, built on demand, outlasted the hold in the Windows VM.
        `${suite.server.url}/pitfalls/boards/a/jobs`,
        at(INDEED_HOST, '/jobs?q=beta'),
      ],
      { SCRAPE_WORKERS: '2' },
    );

    // Without the overlap this test proves nothing, so it is checked first.
    expect(indeedOverlap.releasedBy, `held ${indeedOverlap.heldMs} ms`).toBe('beta');
    const titles = outcome.jobs.map((j) => j.title ?? '');
    for (const p of [...INDEED_SEARCHES.alpha, ...INDEED_SEARCHES.beta]) {
      expect(
        titles.some((t) => t.startsWith(p.title)),
        `${p.title} missing from ${titles}`,
      ).toBe(true);
    }
    // One of the four ships no JSON-LD, so a zero here covers the selector too.
    expect([...INDEED_SEARCHES.beta].map((p) => p.id)).toContain(INDEED_WITHOUT_JSON_LD);
    const health = healthOf(outcome, INDEED_HOST);
    expect(health.unloaded).toBe(0);
    expect(health.unparsed).toBe(0);
  });
});

describe('ZipRecruiter Ireland, whose feed can file another title before the employer', () => {
  // 2026-10-16: 29 of 96 postings listed named their employer "<title> @ <Company>".
  it('stores each listed posting under its employer and place, and nothing its sidebar links', async () => {
    const outcome = await runFetch(suite.api, [
      at(ZIPRECRUITER_HOST, '/jobs/search?q=frontend&sort=published_at'),
    ]);
    const find = (p: { id: string }) => outcome.jobs.find((j) => j.url.includes(`/jobs/${p.id}-`));
    const detail = (p: { id: string }) => suite.api.json<JobDetail>(`/api/jobs/${find(p)?.id}`);
    const { inCity, feedNamed } = ZIPRECRUITER_POSTINGS;

    // Every listed posting was read off the board's host, or the fields below say nothing.
    for (const p of [inCity, feedNamed]) {
      expect(find(p)?.title, `${p.title} missing from ${JSON.stringify(outcome.jobs)}`).toBe(
        p.title,
      );
    }
    expect(feedNamed.employer).toContain(' @ ');
    expect(find(feedNamed)?.company).toBe(feedNamed.company);
    expect(find(inCity)?.company).toBe(inCity.company);

    const city = await detail(inCity);
    expect(city.facts.location).toBe('Waterford, Munster, Ireland');
    expect((await detail(feedNamed)).facts.location).toBe('Ireland');
    // The page lists another posting below this one; the description is this one's alone.
    expect(city.facts.text).toContain(ZIPRECRUITER_SIDEBAR_POSTING.title);
    expect(city.facts.description).toContain(`${inCity.company} is hiring`);
    expect(city.facts.description).not.toContain(ZIPRECRUITER_SIDEBAR_POSTING.title);
    expect(find(ZIPRECRUITER_SIDEBAR_POSTING)).toBeUndefined();

    const health = healthOf(outcome, ZIPRECRUITER_HOST);
    expect(health.unloaded).toBe(0);
    expect(health.unparsed).toBe(0);
  });
});

describe('remotefirstjobs, whose posting pages dropped the JobPosting JSON-LD', () => {
  // 2026-11-16: company, date and place went missing on 12 pages in a row and the
  // dashboard flagged a markup change; the header still showed all three.
  it('reads company, date and every place off the header, and warns of no field', async () => {
    const outcome = await runFetch(suite.api, [at(REMOTEFIRSTJOBS_HOST, '/remote-jobs')]);
    const find = (p: { id: string }) => outcome.jobs.find((j) => j.url.endsWith(`-${p.id}`));
    const location = async (p: { id: string }) =>
      (await suite.api.json<JobDetail>(`/api/jobs/${find(p)?.id}`)).facts.location;
    const { twoPlaces, onePlace, noPlace } = REMOTEFIRSTJOBS_POSTINGS;

    for (const p of Object.values(REMOTEFIRSTJOBS_POSTINGS)) {
      const job = find(p);
      expect(job?.title, `${p.title} missing from ${JSON.stringify(outcome.jobs)}`).toBe(p.title);
      expect(job?.company, JSON.stringify(job)).toBe(p.company);
      expect(job?.posted, JSON.stringify(job)).toBe(REMOTEFIRSTJOBS_POSTED);
    }
    expect(await location(twoPlaces)).toBe('United Kingdom; Spain');
    expect(await location(onePlace)).toBe('Singapore');
    expect(await location(noPlace)).toBeUndefined();
    // A posting may name no place, so its page is no warning either.
    const warnings = fetchLog(suite.api.dataDir).filter(
      (l) => l.event === 'scraperWarnFieldNotParsed',
    );
    expect(warnings).toEqual([]);
  });
});

// The wall that lifts, first page or rotated, is in files of its own: two minutes each.
describe('the search browser meeting a /sorry wall on its first page', () => {
  it('reports the site bot-blocked when the wall never lifts, and still finishes', async () => {
    const outcome = await runFetch(suite.api, [googleSiteUrl(suite.server.url)], {
      GOOGLE_SEARCH_URL: googleSearchUrl(suite.server.url, 'holds'),
    });

    expect(outcome.events).toContain('scraperSiteBotBlocked');
    expect(outcome.events).toContain('schedulerDone');
    expect(outcome.exitCode).toBe(0);
  });
});

describe('a board that changes its markup under its handler', () => {
  const warned = (events: Array<{ event?: string; field?: unknown }>) =>
    events.filter((l) => l.event === 'scraperWarnFieldNotParsed').map((l) => l.field);

  it('flags the fields it stopped finding after two runs, and clears them once they parse', async () => {
    const list = `${suite.server.url}/drift/jobs`;
    const drift = () => suite.api.json<HandlerDrift[]>('/api/handler-health');

    showDriftBatch(0, true);
    await runFetch(suite.api, [list]);
    // One run can be one employer's template: no verdict yet.
    expect(await drift()).toEqual([]);

    showDriftBatch(1, true);
    const second = await runFetch(suite.api, [list]);
    expect(second.jobs.map((j) => j.url)).toEqual(
      expect.arrayContaining(driftPostings(1).map((p) => expect.stringContaining(p.id))),
    );
    const flagged = (field: string) =>
      expect.objectContaining({ field, required: true, missed: 8, missedRuns: 2 });
    // Ashby postings listed by the generic handler, so they count apart from Ashby's own listings.
    expect(await drift()).toEqual([
      { handler: 'ashby via generic', fields: [flagged('company'), flagged('posted')] },
    ]);
    expect(second.events.filter((e) => e === 'handlerDriftFlagged')).toHaveLength(2);
    // The redesign took the place too, but Ashby postings may name none: no warning per page.
    expect(new Set(warned(fetchLog(suite.api.dataDir)))).toEqual(new Set(['company', 'posted']));

    showDriftBatch(2, false);
    const third = await runFetch(suite.api, [list]);
    expect(await drift()).toEqual([]);
    expect(third.events.filter((e) => e === 'handlerDriftCleared')).toHaveLength(2);
  });
});
