import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { pageParseOf } from '#src/handler-health.js';
import { allHandlers } from '#src/handlers/index.js';
import type { SiteHandler } from '#src/handlers/index.js';
import { DETAIL_SOURCE } from '#src/handlers/types.js';
import type { ParsedField } from '@postingwatch/core/health/handler-health';
import { factsFromPage } from '#src/scraper.js';

const byName = new Map(allHandlers().map((h) => [h.name, h]));
const handler = (name: string): SiteHandler => {
  const h = byName.get(name);
  if (!h) throw new Error(`no handler named ${name}`);
  return h;
};

describe('the handler registry', () => {
  it('names every handler once, since site health keeps one record per name', () => {
    const names = allHandlers().map((h) => h.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('declares a field required only where the handler answers for it', () => {
    const hookFor: Record<ParsedField, (h: SiteHandler) => unknown> = {
      company: (h) => h.parseDetailPage,
      posted: (h) => h.parseDetailPage,
      description: (h) => h.parseDetailPage,
      workType: (h) => h.parseWorkTypes,
      location: (h) => h.parseLocation,
    };
    // A cached source hands over its payload's fields, with no hook to ask.
    const isCached = (h: SiteHandler) => h.detailSource?.kind === DETAIL_SOURCE.cached;
    for (const h of allHandlers()) {
      for (const field of h.requiredFields ?? []) {
        expect(isCached(h) || hookFor[field](h), `${h.name} requires ${field}`).toBeTruthy();
      }
    }
  });
});

describe('required fields against the saved pages', () => {
  // A long enough text to count as loaded; the fixture's own text is not under test.
  const TEXT = 'Frontend engineer, React and TypeScript. '.repeat(30);
  const site = { key: 'test', name: 'test', url: 'https://example.com', enabled: true };

  // Not builtin: its saved page predates the JSON-LD its company and date come from, which
  // 6 of 6 live pages carried on 2026-09-29..10-03.
  it.each([
    ['arbeitnow', 'arbeitnow-detail.html', 'https://www.arbeitnow.com/jobs/companies/acme/x-123'],
    ['arc', 'arc-detail.html', 'https://arc.dev/remote-jobs/j/acme-frontend-engineer-abc'],
    ['ashby', 'ashby-detail.html', 'https://jobs.ashbyhq.com/pine-otter/1'],
    ['dice', 'dice-detail.html', 'https://www.dice.com/job-detail/1'],
    [
      'edtechjobs',
      'edtechjobs-detail-onsite.html',
      'https://edtechjobs.io/jobs/24d2f7e4-09bf-4355-88a6-a7becb9c32b0-software-engineer-frontend-backend-fullstack',
    ],
    [
      'edtechjobs',
      'edtechjobs-detail-remote.html',
      'https://edtechjobs.io/jobs/d9a5ebdb-101f-4cb2-bbb2-a8c35cb70f38-senior-web-developer',
    ],
    ['forcepull', 'forcepull-detail.html', 'https://forcepull.com/jobs/1'],
    ['greenhouse', 'greenhouse-detail.html', 'https://job-boards.greenhouse.io/acme/jobs/1'],
    ['icims', 'icims-detail.html', 'https://careers-acme.icims.com/jobs/1/job?in_iframe=1'],
    ['icims', 'icims-detail-remote.html', 'https://careers-acme.icims.com/jobs/2/job?in_iframe=1'],
    ['indeed', 'indeed-detail.html', 'https://www.indeed.com/viewjob?jk=1'],
    ['jobvite', 'jobvite-detail.html', 'https://jobs.jobvite.com/zinc-falcon/job/q61kPdtG'],
    ['levelsfyi', 'levelsfyi-detail.html', 'https://www.levels.fyi/jobs?jobId=1'],
    [
      'lever',
      'lever-detail.html',
      'https://jobs.lever.co/hazel-marsh/0af577f3-813d-4763-9733-c6aaeb5211e7',
    ],
    ['linkedin-detail', 'linkedin-detail-remote.html', 'https://www.linkedin.com/jobs/view/1'],
    ['nodesk', 'nodesk-detail.html', 'https://nodesk.co/remote-jobs/acme-frontend/'],
    ['nofluffjobs', 'nofluffjobs-detail.html', 'https://nofluffjobs.com/job/frontend-acme'],
    [
      'onlyfrontendjobs',
      'onlyfrontendjobs-detail-jsonld.html',
      'https://www.onlyfrontendjobs.com/jobs/senior-software-engineer-typescript-frontend-aiml-lichen-quarry-20524261',
    ],
    [
      'onlyfrontendjobs',
      'onlyfrontendjobs-detail-label.html',
      'https://www.onlyfrontendjobs.com/jobs/senior-design-engineer-garnet-meadow-4817',
    ],
    ['recruitee', 'recruitee-detail.html', 'https://cinderatlas.recruitee.com/o/engineer'],
    ['remotefirstjobs', 'remotefirstjobs-detail-india.html', 'https://remotefirstjobs.com/jobs/1'],
    ['smartrecruiters', 'smartrecruiters-detail.html', 'https://jobs.smartrecruiters.com/Acme/1'],
    ['workable', 'workable-detail.html', 'https://apply.workable.com/acme/j/1/'],
    ['workatastartup', 'workatastartup-detail.html', 'https://www.workatastartup.com/jobs/1'],
    ['workday', 'workday-detail.html', 'https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/1'],
    [
      'ziprecruiter',
      'ziprecruiter-detail.html',
      'https://www.ziprecruiter.ie/jobs/599317102-front-end-developer-at-cedar-bison',
    ],
  ])('%s finds every field it requires on %s', (name, fixture, url) => {
    const html = fs.readFileSync(path.join(import.meta.dirname, '../fixtures', fixture), 'utf8');
    const meta = { title: '', date: '', resolvedUrl: url, html };
    const parse = pageParseOf(handler(name), factsFromPage(site, url, TEXT, meta, handler(name)));
    expect(parse?.missed.filter((f) => parse.required.includes(f))).toEqual([]);
  });
});
