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
import { edtechjobsHandler } from './edtechjobs.js';
import { onlyfrontendjobsHandler } from './onlyfrontendjobs.js';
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
  { match: (url) => url.includes('edtechjobs.io'), handler: edtechjobsHandler },
  { match: (url) => url.includes('onlyfrontendjobs.com'), handler: onlyfrontendjobsHandler },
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
