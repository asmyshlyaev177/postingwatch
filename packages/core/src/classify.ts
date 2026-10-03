import { config } from './config.js';
import { daysSincePosted } from './format-date.js';
import { isAllowedLanguage } from './language.js';
import {
  countryExcluded,
  excludedCountryCodes,
  locationNotAllowed,
  placeExclusion,
} from './location/location.js';
import { hasOutsideExclusion } from './location/outside-exclusion.js';
import { hasBorderlessClaim } from './location/regions.js';
import * as fmt from './log-formats.js';
import {
  classifyIsRemote,
  classifyJobEligibility,
  classifyJobLanguageReq,
  classifyJobPage,
  classifyJobRelevance,
  classifyJobSalary,
  classifyLocationCountry,
  withJobFacts,
} from './ollama.js';
import { MIN_PARSED_DESCRIPTION_CHARS } from './health/page-kind.js';
import { getLastModelError, type ModelFailure } from './model-health.js';
import {
  addUrl,
  computeDescriptionSimhash,
  computeSimhash,
  findSimhashDuplicate,
  rememberSimhash,
} from './urls.js';
import type { SimhashMatch } from './urls.js';
import {
  companyFromTitle,
  countDistinctKeywords,
  findKeywords,
  matchesBlacklistedCompany,
  matchesStopWord,
} from './utils.js';
import { mayBeRemote, workTypeMismatch } from './work-type.js';
import type { ClassifyOutcome, JobFacts } from './types.js';

/** The row being classified; only its identity matters here. */
export interface JobRef {
  id: number;
  site: string;
}

/** What a job the model never answered is stored with. */
export const NO_MODEL_ANSWER = 'no answer from the model';

/** The model gave no answer, so the job has no verdict yet; the worker tries it again. */
export class NoModelAnswerError extends Error {
  /** What the model layer reported for the call that failed, when it reported anything. */
  readonly failure: ModelFailure | null;

  constructor(failure: ModelFailure | null) {
    super(NO_MODEL_ANSWER);
    this.name = 'NoModelAnswerError';
    this.failure = failure;
  }
}

interface Meta {
  title?: string;
  company?: string;
  posted?: string;
}

type DropArgs<T> = T & { url: string };

/** Log the drop and turn its dashboard-facing reason into the outcome. */
function drop<T extends Record<string, unknown>>(
  entry: fmt.DropEntry<DropArgs<T>>,
  args: DropArgs<T>,
  meta: Meta = {},
): ClassifyOutcome {
  entry.log(args);
  return { status: 'dropped', reason: entry.reason(args), ...meta };
}

/**
 * The page fingerprints like a URL on record: with a job behind it the posting
 * merges in as another address, without one it is dropped as seen.
 */
function duplicate(job: JobRef, url: string, dup: SimhashMatch, meta: Meta): ClassifyOutcome {
  const args = { url, matchedUrl: dup.url, distance: dup.distance };
  if (dup.jobId === null) {
    addUrl(dup.url, job.id);
    return drop(fmt.scraperDropSimhashDup, args, meta);
  }
  fmt.scraperMergeSimhashDup.log(args);
  return { status: 'duplicate', duplicateOf: dup.jobId, ...meta };
}

/**
 * Every gate, in the order the scraper has always run them (./CLAUDE.md).
 * withJobFacts scopes the merged route to ONE model call; locally it is inert.
 */
export function classifyJob(job: JobRef, facts: JobFacts): Promise<ClassifyOutcome> {
  return withJobFacts(() => classifyInner(job, facts));
}

/** EXCLUDED_LOCATIONS: a certain place decides, and an uncertain one asks the model its country. */
async function isPlaceExcluded(url: string, location: string): Promise<boolean> {
  const verdict = placeExclusion(location);
  if (verdict !== 'uncertain') return verdict === 'excluded';
  if (!config.locationLlmFallback || excludedCountryCodes().size === 0) return false;
  const resolved = await classifyLocationCountry(url, location);
  return countryExcluded(resolved?.countryCode ?? null);
}

/** The screen's drop, or the excluded place it held for the model's remote verdict to settle. */
type Screened = { dropped: ClassifyOutcome } | { heldExclusion: string | null };

/** Bot walls, empty pages, keywords and the work type: what the page alone rules out. */
function screenPage(url: string, facts: JobFacts): ClassifyOutcome | null {
  const title = facts.title ?? '';
  if (facts.botWall === 'block') return drop(fmt.scraperDropBotBlock, { url });
  if (facts.botWall) return drop(fmt.scraperDropBotChallenge, { url });
  if (!facts.text) return drop(fmt.scraperDropEmptyPage, { url });
  const found = findKeywords(`${title}\n${facts.text}`, config.keywords);
  // A minimum past what the list can count would drop every posting.
  const min = Math.min(config.minKeywords, countDistinctKeywords(config.keywords));
  if (found.length < min) {
    return drop(fmt.scraperDropNoKeywords, { url, title: title.slice(0, 60), found, min });
  }
  if (workTypeMismatch(facts.workTypes ?? [], facts.workTypeSkipUnknown ?? false)) {
    return drop(fmt.scraperDropWorkTypeMismatch, { url });
  }
  return null;
}

/** The place gates. A remote posting's excluded place is held when its text claims no borders. */
async function screenPlace(url: string, facts: JobFacts, llmText: string): Promise<Screened> {
  const { location } = facts;
  const workTypes = facts.workTypes ?? [];
  if (location === undefined) return { heldExclusion: null };
  let heldExclusion: string | null = null;
  if (await isPlaceExcluded(url, location)) {
    // A board's place field holds one country; "work from anywhere" lives in the text.
    if (!mayBeRemote(workTypes) || !hasBorderlessClaim(llmText)) {
      return { dropped: drop(fmt.scraperDropExcludedLocation, { url, location }) };
    }
    fmt.scraperHoldExcludedLocation.log({ url, location });
    heldExclusion = location;
  }
  if (locationNotAllowed(location, workTypes)) {
    return { dropped: drop(fmt.scraperDropNotAllowedLocation, { url, location }) };
  }
  return { heldExclusion };
}

async function screen(facts: JobFacts, llmText: string): Promise<Screened> {
  const url = facts.resolvedUrl || facts.url;
  const pageDrop = screenPage(url, facts);
  if (pageDrop) return { dropped: pageDrop };
  const place = await screenPlace(url, facts, llmText);
  if ('dropped' in place) return place;
  if (facts.skipReason) {
    return { dropped: drop(fmt.scraperDropHandlerFilter, { url, filter: facts.skipReason }) };
  }
  return place;
}

async function classifyInner(job: JobRef, facts: JobFacts): Promise<ClassifyOutcome> {
  const url = facts.resolvedUrl || facts.url;
  if (facts.skipClassification) {
    return { status: 'passed', title: facts.title || job.site };
  }
  // The parsed description excludes site chrome (nav, sidebar, country lists)
  // that dilutes the signal and wastes LLM context; full page text is fallback.
  const description = facts.description ?? '';
  const hasParsedDescription = description.length >= MIN_PARSED_DESCRIPTION_CHARS;
  const llmText = hasParsedDescription ? description : facts.text;
  const screened = await screen(facts, llmText);
  if ('dropped' in screened) return screened.dropped;

  const workTypeConfirmed = (facts.workTypes?.length ?? 0) > 0;
  const title = facts.title || url;
  const date = facts.posted ?? '';
  const company = facts.company || companyFromTitle(title) || undefined;
  const meta: Meta = { title, company, posted: date || undefined };

  const blacklisted = matchesBlacklistedCompany(company, config.blacklistedCompanies);
  if (blacklisted) {
    return drop(
      fmt.scraperDropBlacklistedCompany,
      { url, company: blacklisted, title: title.slice(0, 60) },
      meta,
    );
  }

  // The description is the strongest signal, but a partially-hydrated LinkedIn
  // page has only chrome + title, where title+pageText still catches reposts.
  const simhash = hasParsedDescription
    ? computeDescriptionSimhash(title, description)
    : computeSimhash(`${title}\n${facts.text}`);
  const simhashDup = findSimhashDuplicate(simhash, job.id);
  // Matching on page text is fine; STORING it is not — it carries per-board
  // chrome that would poison dedup for every later copy of the job.
  if (hasParsedDescription) rememberSimhash(url, simhash);
  else fmt.scraperSkipSimhashStore.log({ url });
  if (simhashDup) return duplicate(job, url, simhashDup, meta);

  const stop = matchesStopWord(title, config.stopWords);
  if (stop)
    return drop(fmt.scraperDropStopWord, { url, stopWord: stop, title: title.slice(0, 80) }, meta);

  fmt.scraperClassifying.log({ url, title: title.slice(0, 60), company, source: job.site });
  if (facts.networkIdleTimedOut) {
    fmt.scraperWarnNetworkIdleTimeout.log({ url, chars: facts.text.length });
  }

  const llmSource = hasParsedDescription ? 'description' : 'pageText';
  fmt.scraperDebugLangInput.log({ langSource: llmSource, langText: llmText });

  const langCheck = await isAllowedLanguage(llmText, url);
  if (!langCheck.ok) {
    return drop(fmt.scraperDropLang, { url, langSource: llmSource, lang: langCheck.code }, meta);
  }
  const langReq = await classifyJobLanguageReq(url, llmText);
  if (langReq?.requiresOtherLanguage) {
    return drop(fmt.scraperDropLang, { url, langSource: 'required' }, meta);
  }

  const classification = await classifyJobPage(url, llmText);
  // Null is a call that failed, not a "no". On the merged route it is every gate's
  // answer at once, so keeping the job would pass it unread; the worker retries it.
  if (!classification) throw new NoModelAnswerError(getLastModelError());
  if (!classification.isJob) return drop(fmt.scraperDropIsJobFalse, { url }, meta);

  // An unparsed date keeps the entry.
  const days = daysSincePosted(date);
  // 0 means no limit, as the knob documents — without this `days <= 0` would
  // keep only what was posted today.
  const ageOk = days === null || config.maxAgeDays === 0 || days <= config.maxAgeDays;
  if (!ageOk) {
    return drop(
      fmt.scraperDropAge,
      { maxDays: config.maxAgeDays, url, posted: date, daysAgo: days! },
      meta,
    );
  }
  fmt.scraperAgeCheck.log({ url, posted: date, daysAgo: days });

  // Two verdicts from one call: attendance (drops here) and geography (applied
  // last). A site's own badge outranks the model, but says nothing about where.
  const remote = await classifyIsRemote(url, llmText);
  if (remote && !remote.isRemote && !workTypeConfirmed) {
    return drop(fmt.scraperDropIsRemoteFalse, { url }, meta);
  }
  // Only the model's own reading lifts a held exclusion; the body regex alone would let
  // "Work From Anywhere Culture" perks through.
  if (screened.heldExclusion !== null && !remote?.modelReaches) {
    return drop(fmt.scraperDropExcludedLocation, { url, location: screened.heldExclusion }, meta);
  }

  // Too sparse to classify (partial LinkedIn hydration): the small model guesses
  // "backend" for half of these. A parsed description is the posting: always asked.
  if (hasParsedDescription || llmText.length >= config.relevanceMinChars) {
    const relevance = await classifyJobRelevance(url, llmText);
    if (!relevance?.isRelevant) return drop(fmt.scraperDropIsRelevantFalse, { url }, meta);
  }

  if (hasOutsideExclusion(llmText)) {
    return drop(fmt.scraperDropOutsideExclusion, { url }, meta);
  }

  const eligibility = await classifyJobEligibility(url, llmText);
  if (eligibility?.requiresGovEligibility) {
    return drop(fmt.scraperDropUsEligibility, { url }, meta);
  }

  const salary = await classifyJobSalary(url, llmText);
  if (salary?.belowMinSalary) return drop(fmt.scraperDropBelowSalary, { url }, meta);

  // Applied LAST, so the bucket holds only jobs that failed on reach alone. Not a
  // drop: withheld from notifications, shown with a "geo" badge. Null fails open.
  if (remote && !remote.geoOk) {
    fmt.scraperGeoRestricted.log({
      url,
      reason: remote.reason,
      locations: remote.locations,
      title: title.slice(0, 120),
      company,
      posted: date || undefined,
    });
    return { status: 'geo', reason: remote.reason, locations: remote.locations, ...meta };
  }

  return { status: 'passed', ...meta };
}
