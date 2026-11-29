import type { SiteHandler } from './types.js';
import {
  linkedinSearchHandler,
  linkedinPublicSearchHandler,
  linkedinDetailHttpHandler,
} from './linkedin.js';
import { wttjHandler } from './welcometothejungle.js';
import { builtinHandler } from './builtin.js';
import { greenhouseHandler } from './greenhouse.js';
import { indeedHandler } from './indeed.js';
import { workableHandler } from './workable.js';
import { ycombinatorHandler } from './ycombinator.js';
import { wellfoundHandler } from './wellfound.js';
import { workingnomadsHandler } from './workingnomads.js';
import { startupHandler } from './startup.js';
import { findworkHandler } from './findwork.js';
import { whoishiringHandler } from './whoishiring.js';
import { fourDayWeekHandler } from './4dayweek.js';
import { euremotejobsHandler } from './euremotejobs.js';
import { techtreeHandler } from './techtree.js';
import { levelsfyiHandler } from './levelsfyi.js';
import { jaabzHandler } from './jaabz.js';
import { remoteokHandler } from './remoteok.js';
import { weworkremotelyHandler } from './weworkremotely.js';
import { remotefirstjobsHandler } from './remotefirstjobs.js';
import { remotefrontendjobsHandler } from './remotefrontendjobs.js';
import { arcHandler } from './arc.js';
import { diceHandler } from './dice.js';
import { workatastartupHandler } from './workatastartup.js';
import { forcepullHandler } from './forcepull.js';
import { devjobsHandler } from './devjobs.js';
import { arbeitnowHandler } from './arbeitnow.js';
import { landingjobsHandler } from './landingjobs.js';
import { nofluffjobsHandler } from './nofluffjobs.js';
import { nodeskHandler } from './nodesk.js';
import { googleHandler } from './google.js';
import { atsHandler } from './ats.js';
import { leverHandler } from './lever.js';
import { ashbyHandler } from './ashby.js';
import { smartrecruitersHandler } from './smartrecruiters.js';
import { recruiteeHandler } from './recruitee.js';
import { workdayHandler } from './workday.js';
import { jobviteHandler } from './jobvite.js';
import { icimsHandler } from './icims.js';
import { ziprecruiterHandler } from './ziprecruiter.js';
import { nvbHandler, isNvbPage } from './nvb.js';
import { helloworkHandler, isHelloworkPage } from './hellowork.js';
import { jobatHandler, isJobatPage } from './jobat.js';
import { netempregosHandler, isNetempregosPage } from './netempregos.js';
import { startupjobsHandler, isStartupjobsPage } from './startupjobs.js';
import { jobindexHandler, isJobindexPage } from './jobindex.js';
import { theprotocolHandler, isTheprotocolPage } from './theprotocol.js';
import { apecHandler, isApecPage } from './apec.js';
import { getinitHandler, isGetinitPage } from './getinit.js';
import { infojobsHandler, isInfojobsPage } from './infojobs.js';
import { jobsczHandler, isJobsCzPage } from './jobscz.js';
import { finnHandler, isFinnJobPage } from './finn.js';
import { cvlibraryHandler, isCvLibraryPage } from './cvlibrary.js';
import { pracujHandler, isPracujPage } from './pracuj.js';
import { karriereHandler, isKarrierePage } from './karriere.js';
import { duunitoriHandler, isDuunitoriPage } from './duunitori.js';
import { stepstoneHandler, isStepstonePage } from './stepstone.js';
import { trademeHandler, isTrademeJobsPage } from './trademe.js';
import { totaljobsHandler, isTotaljobsPage } from './totaljobs.js';
import { seekHandler, isSeekPage } from './seek.js';
import { freeworkHandler, isFreeworkPage } from './freework.js';
import { tecnoempleoHandler, isTecnoempleoPage } from './tecnoempleo.js';
import { platsbankenHandler } from './platsbanken.js';
import { jobbankHandler, isJobbankPage } from './jobbank.js';
import { francetravailHandler, isFranceTravailPage } from './francetravail.js';
import { jobschHandler, isJobsChPage } from './jobsch.js';
import { justjoinHandler, isJustjoinPage } from './justjoin.js';
import { jobillicoHandler } from './jobillico.js';
import { reedHandler, isReedPage } from './reed.js';
import { hhHandler, isHhPage } from './hh.js';
import { edtechjobsHandler } from './edtechjobs.js';
import { onlyfrontendjobsHandler } from './onlyfrontendjobs.js';
import { monsterHandler } from './monster.js';
import { channelOf } from '@postingwatch/core/telegram-channels';
import { telegramHandler } from './telegram.js';
import { genericHandler } from './generic.js';

const registry: Array<{ match: (url: string) => boolean; handler: SiteHandler }> = [
  {
    // Public job search — no login, infinite scroll, /jobs/search?keywords=...
    match: (url) => /linkedin\.com\/jobs\/search\?/.test(url),
    handler: linkedinPublicSearchHandler,
  },
  {
    match: (url) =>
      url.includes('linkedin.com/jobs/search-results') ||
      url.includes('linkedin.com/jobs/collections'),
    handler: linkedinSearchHandler,
  },
  {
    // workTypeSkipUnknown:false because static HTML renders no badge, and
    // f_WT=2 in the search URL already filters to remote server-side.
    match: (url) => url.includes('linkedin.com/jobs/view/'),
    handler: linkedinDetailHttpHandler,
  },
  { match: (url) => url.includes('welcometothejungle.com'), handler: wttjHandler },
  { match: (url) => url.includes('builtin.com'), handler: builtinHandler },
  { match: (url) => url.includes('greenhouse.io'), handler: greenhouseHandler },
  { match: (url) => url.includes('indeed.com'), handler: indeedHandler },
  { match: (url) => url.includes('workable.com'), handler: workableHandler },
  {
    // Postings live under /companies/<slug>/jobs/<id>, outside the /jobs listings.
    match: (url) => /ycombinator\.com\/(jobs|companies\/[^/]+\/jobs\/)/.test(url),
    handler: ycombinatorHandler,
  },
  { match: (url) => url.includes('wellfound.com'), handler: wellfoundHandler },
  { match: (url) => url.includes('workingnomads.com'), handler: workingnomadsHandler },
  { match: (url) => url.includes('startup.jobs'), handler: startupHandler },
  { match: (url) => url.includes('findwork.dev'), handler: findworkHandler },
  { match: (url) => url.includes('whoishiring.io'), handler: whoishiringHandler },
  { match: (url) => url.includes('4dayweek.io'), handler: fourDayWeekHandler },
  { match: (url) => url.includes('euremotejobs.com'), handler: euremotejobsHandler },
  { match: (url) => url.includes('jobs.techtree.dev'), handler: techtreeHandler },
  { match: (url) => url.includes('levels.fyi/jobs'), handler: levelsfyiHandler },
  { match: (url) => url.includes('jaabz.com'), handler: jaabzHandler },
  { match: (url) => url.includes('remoteok.com'), handler: remoteokHandler },
  { match: (url) => url.includes('weworkremotely.com'), handler: weworkremotelyHandler },
  { match: (url) => url.includes('remotefirstjobs.com'), handler: remotefirstjobsHandler },
  {
    match: (url) => url.includes('remotefrontendjobs.com'),
    handler: remotefrontendjobsHandler,
  },
  { match: (url) => url.includes('arc.dev'), handler: arcHandler },
  { match: (url) => url.includes('dice.com'), handler: diceHandler },
  { match: (url) => url.includes('workatastartup.com'), handler: workatastartupHandler },
  { match: (url) => url.includes('forcepull.com'), handler: forcepullHandler },
  { match: (url) => url.includes('devjobs.at'), handler: devjobsHandler },
  { match: (url) => url.includes('arbeitnow.com'), handler: arbeitnowHandler },
  { match: (url) => url.includes('landing.jobs'), handler: landingjobsHandler },
  { match: (url) => url.includes('nofluffjobs.com'), handler: nofluffjobsHandler },
  { match: (url) => url.includes('nodesk.co'), handler: nodeskHandler },
  // Not ziprecruiter.com: the US site is another app, and its pages stay generic.
  { match: (url) => url.includes('ziprecruiter.ie'), handler: ziprecruiterHandler },
  // A host test: other sites carry nationalevacaturebank.nl links in their query strings.
  { match: isNvbPage, handler: nvbHandler },
  // A host test: a channel's preview and its messages; other t.me links name no channel.
  { match: (url) => channelOf(url) !== null, handler: telegramHandler },
  { match: isHelloworkPage, handler: helloworkHandler },
  // A host test: other sites carry jobat.be links in their query strings.
  { match: isJobatPage, handler: jobatHandler },
  // A host test: other sites carry net-empregos.com links in their query strings.
  { match: isNetempregosPage, handler: netempregosHandler },
  // A host test: other sites carry startupjobs.cz links in their query strings.
  { match: isStartupjobsPage, handler: startupjobsHandler },
  // A host test: other sites carry jobindex.dk links in their query strings, and it-jobbank.dk is another app.
  { match: isJobindexPage, handler: jobindexHandler },
  // A host and path test: company, salary and blog pages share the host, and other sites link it.
  { match: isTheprotocolPage, handler: theprotocolHandler },
  // A host and path test: the advice pages and the recruiter side share the host, and other sites link it.
  { match: isApecPage, handler: apecHandler },
  // A host test: other sites carry get-in-it.de links in their query strings.
  { match: isGetinitPage, handler: getinitHandler },
  // Search and postings only: employer pages (`/<co>/em-i…`, `<co>.ofertas-trabajo.infojobs.net`) stay generic.
  { match: isInfojobsPage, handler: infojobsHandler },
  // A host test: other sites carry jobs.cz links, and a career site's own listing is not the board.
  { match: isJobsCzPage, handler: jobsczHandler },
  // A host and path test: finn.no's homes, cars and Torget share the host with its jobs.
  { match: isFinnJobPage, handler: finnHandler },
  // A host test: other sites carry cv-library.co.uk links in their query strings.
  { match: isCvLibraryPage, handler: cvlibraryHandler },
  // A host test: www.pracuj.pl also appears inside other sites' URLs, and pracodawcy.pracuj.pl is employer pages.
  { match: isPracujPage, handler: pracujHandler },
  // A host test: other sites carry karriere.at links in their query strings.
  { match: isKarrierePage, handler: karriereHandler },
  // A host test: other sites carry duunitori.fi links in their query strings.
  { match: isDuunitoriPage, handler: duunitoriHandler },
  // A host test over the group's country boards: other sites carry their links in query strings.
  { match: isStepstonePage, handler: stepstoneHandler },
  // A host and path test: Trade Me's property, motors and marketplace listings share the host.
  { match: isTrademeJobsPage, handler: trademeHandler },
  // totaljobs.com and irishjobs.ie, one StepStone app; a host test, since other sites link to them.
  { match: isTotaljobsPage, handler: totaljobsHandler },
  // A host test: SEEK's employer site and help centre are other apps on seek.com subdomains.
  { match: isSeekPage, handler: seekHandler },
  // A host test: city listings, the forum and the blog share the host and are not the search.
  { match: isFreeworkPage, handler: freeworkHandler },
  // A host test: company pages (`/<co>/re-N`) are not boards, and other sites carry its links.
  { match: isTecnoempleoPage, handler: tecnoempleoHandler },
  // The search API only: a posting page is an SPA, and its facts come from the search payload.
  {
    match: (url) => url.startsWith('https://jobsearch.api.jobtechdev.se/'),
    handler: platsbankenHandler,
  },
  // A host test: the market reports and the expired page share the host and are not postings.
  { match: isJobbankPage, handler: jobbankHandler },
  // A host test: the board's SEO category pages (/offres/emploi/…) are not the search.
  { match: isFranceTravailPage, handler: francetravailHandler },
  // A host test: other sites carry jobs.ch links in their URLs, and its company pages are not boards.
  { match: isJobsChPage, handler: jobschHandler },
  // A host test: brand pages are not boards, and other sites carry its links in query strings.
  { match: isJustjoinPage, handler: justjoinHandler },
  { match: (url) => /^https?:\/\/(www\.)?jobillico\.com\//.test(url), handler: jobillicoHandler },
  // A host test: other sites carry reed.co.uk links in their query strings.
  { match: isReedPage, handler: reedHandler },
  // A host test: hh.ru also appears inside other sites' URLs, and its employer pages are not boards.
  { match: isHhPage, handler: hhHandler },
  { match: (url) => url.includes('edtechjobs.io'), handler: edtechjobsHandler },
  { match: (url) => url.includes('onlyfrontendjobs.com'), handler: onlyfrontendjobsHandler },
  // Only the US host was read; monster.co.uk, monster.de and the rest stay generic until checked.
  { match: (url) => /^https?:\/\/www\.monster\.com\//.test(url), handler: monsterHandler },
  // Google-search launcher (briansjobsearch-style) + the ATS detail domains its
  // results land on. Greenhouse/Workable/LinkedIn are already registered above.
  { match: (url) => url.includes('google.com/search'), handler: googleHandler },
  // Pseudo-URL: the handler reads vendor APIs, so nothing navigates here.
  { match: (url) => url.startsWith('https://ats.local/'), handler: atsHandler },
  { match: (url) => url.includes('lever.co'), handler: leverHandler },
  { match: (url) => url.includes('ashbyhq.com'), handler: ashbyHandler },
  { match: (url) => url.includes('smartrecruiters.com'), handler: smartrecruitersHandler },
  { match: (url) => url.includes('recruitee.com'), handler: recruiteeHandler },
  { match: (url) => url.includes('myworkdayjobs.com'), handler: workdayHandler },
  { match: (url) => url.includes('jobvite.com'), handler: jobviteHandler },
  { match: (url) => /\.icims\.com\//.test(url), handler: icimsHandler },
];

/** Always returns a handler — site-specific if registered, generic otherwise. */
export function getHandler(url: string): SiteHandler {
  return registry.find((entry) => entry.match(url))?.handler ?? genericHandler;
}

/** Every handler a URL can resolve to, the generic one included. */
export const allHandlers = (): SiteHandler[] => [
  ...new Set([...registry.map((entry) => entry.handler), genericHandler]),
];

export type { SiteHandler };
