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
    ['hh', 'hh-detail.html', 'https://hh.ru/vacancy/351992962'],
    ['hellowork', 'hellowork-detail.html', 'https://www.hellowork.com/fr-fr/emplois/16591918.html'],
    [
      'hellowork',
      'hellowork-detail-unstated.html',
      'https://www.hellowork.com/fr-fr/emplois/54930880.html',
    ],
    [
      'jobat',
      'jobat-detail.html',
      'https://www.jobat.be/en/jobs/data-engineer-i-databricks/job_32921392',
    ],
    [
      'startupjobs',
      'startupjobs-detail.html',
      'https://www.startupjobs.cz/nabidka/43864694/backend-rust-developer',
    ],
    [
      'startupjobs',
      'startupjobs-detail-remote.html',
      'https://www.startupjobs.cz/nabidka/68213645/node-js-developer-medior-senior-full-remote-greenfield-projekty',
    ],
    [
      'netempregos',
      'netempregos-detail-office.html',
      'https://www.net-empregos.com/11073771/frontend-developer-react/',
    ],
    ['jobindex', 'jobindex-detail.html', 'https://www.jobindex.dk/jobannonce/h1704469'],
    ['jobindex', 'jobindex-detail-crawled.html', 'https://www.jobindex.dk/jobannonce/r14058032'],
    [
      'theprotocol',
      'theprotocol-detail.html',
      'https://theprotocol.it/szczegoly/praca/ux-designer-gliwice-chorzowska-50,oferta,01000000-36eb-e0c4-6593-08df3035249c',
    ],
    [
      'apec',
      'apec-detail.html',
      'https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/411490501I',
    ],
    [
      'apec',
      'apec-detail-unstated.html',
      'https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/839622709H',
    ],
    ['getinit', 'getinit-detail.html', 'https://www.get-in-it.de/jobsuche/p007989'],
    ['getinit', 'getinit-detail-basic.html', 'https://www.get-in-it.de/jobsuche/p555059'],
    ['jobscz', 'jobscz-detail.html', 'https://www.jobs.cz/rpd/3706205424/'],
    [
      'jobscz',
      'jobscz-detail-career.html',
      'https://zinc-tundra.jobs.cz/vacancy-detail?r=detail&id=3920417756&rps=0',
    ],
    [
      'jobscz',
      'jobscz-detail-career-hero.html',
      'https://indigo-prairie.jobs.cz/detail-pozice?r=detail&id=3184620593&rps=0',
    ],
    [
      'infojobs',
      'infojobs-detail.html',
      'https://www.infojobs.net/alcobendas/desarrollador-senior-react/of-i20a0517d8b429ba5bc342200a082ed',
    ],
    [
      'infojobs',
      'infojobs-detail-hybrid.html',
      'https://www.infojobs.net/barcelona/desarrollador-senior-frontend-angular/of-i4c0cdd86b24435830fae613d9b7524',
    ],
    ['finn', 'finn-detail.html', 'https://www.finn.no/job/ad/314698619'],
    ['finn', 'finn-detail-remote.html', 'https://www.finn.no/job/ad/203397412'],
    ['finn', 'finn-detail-unstated.html', 'https://www.finn.no/job/ad/396840203'],
    [
      'pracuj',
      'pracuj-detail.html',
      'https://www.pracuj.pl/praca/frontend-developer-m-f-warszawa,oferta,9892548853',
    ],
    ['karriere', 'karriere-detail.html', 'https://www.karriere.at/jobs/99318894'],
    ['karriere', 'karriere-detail-branded.html', 'https://www.karriere.at/jobs/42286858'],
    [
      'cvlibrary',
      'cvlibrary-detail.html',
      'https://www.cv-library.co.uk/job/464847574/full-stack-engineer',
    ],
    [
      'duunitori',
      'duunitori-detail.html',
      'https://duunitori.fi/tyopaikat/tyo/sovelluskehittaja-application-developer-stsyo-39816004',
    ],
    [
      'duunitori',
      'duunitori-detail-english.html',
      'https://duunitori.fi/tyopaikat/tyo/early-interest-senior-fullstack-engineer-helsinki-stshe-49423529',
    ],
    [
      'stepstone',
      'stepstone-detail.html',
      'https://www.stepstone.de/stellenangebote--Software-Engineer-Fullstack-NET-Vue-js-basalt-bison-AG--99018217-inline.html',
    ],
    [
      'trademe',
      'trademe-detail.html',
      'https://www.trademe.co.nz/a/jobs/it/programming-development/auckland/auckland-city/full-time/listing/6646873867',
    ],
    [
      'totaljobs',
      'totaljobs-detail.html',
      'https://www.totaljobs.com/job/senior-full-stack-engineer-integrations/aspen-quarry-job333508974',
    ],
    [
      'totaljobs',
      'irishjobs-detail.html',
      'https://www.irishjobs.ie/job/forward-deployed-software-engineer/granite-bison-job251109737',
    ],
    ['seek', 'seek-detail.html', 'https://nz.seek.com/job/23350049'],
    ['seek', 'seek-detail-hybrid.html', 'https://nz.seek.com/job/23350049'],
    ['seek', 'seek-detail-onsite.html', 'https://nz.seek.com/job/23350049'],
    [
      'freework',
      'freework-detail.html',
      'https://www.free-work.com/fr/tech-it/job-mission/developpeur-front-end-javascript-node-react-angular-vue/developpeur-fullstack-net-react-js-2',
    ],
    [
      'freework',
      'freework-detail-onsite.html',
      'https://www.free-work.com/fr/tech-it/job-mission/ingenieur-devops-cloud/ingenieur-developpement-logiciel-java-c-devops',
    ],
    ['jobbank', 'jobbank-detail.html', 'https://www.jobbank.gc.ca/jobsearch/jobposting/93254518'],
    [
      'jobbank',
      'jobbank-detail-partner.html',
      'https://www.jobbank.gc.ca/jobsearch/jobposting/50456098',
    ],
    [
      'tecnoempleo',
      'tecnoempleo-detail.html',
      'https://www.tecnoempleo.com/senior-frontend-developer-react-go-opal-zephyr/javascript-typescript/rf-16488726506bb1aad057',
    ],
    [
      'tecnoempleo',
      'tecnoempleo-detail-hybrid.html',
      'https://www.tecnoempleo.com/frontend-junior-lichen-quarry/react-typescript/rf-0123456789abcdef0123',
    ],
    [
      'jobsch',
      'jobsch-detail.html',
      'https://www.jobs.ch/en/vacancies/detail/9f30bca5-a1c8-4a34-8551-eb2e1c043e23/',
    ],
    [
      'justjoin',
      'justjoin-detail.html',
      'https://justjoin.it/job-offer/full-stack-engineer-krakow-javascript',
    ],
    [
      'jobillico',
      'jobillico-detail.html',
      'https://www.jobillico.com/en/job-offer/birch-raven/senior-ai-software-developer-python-generative-ai-/90194436',
    ],
    [
      'reed',
      'reed-detail.html',
      'https://www.reed.co.uk/jobs/full-stack-developer-net-react/28051892',
    ],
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
    [
      'monster',
      'monster-detail.html',
      'https://www.monster.com/job-openings/x--00000000-0000-0000-0000-000000000001',
    ],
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
    [
      'remotefirstjobs',
      'remotefirstjobs-detail-noindex.html',
      'https://remotefirstjobs.com/jobs/2',
    ],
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
