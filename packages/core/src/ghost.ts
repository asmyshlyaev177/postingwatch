/**
 * A "likely ghost" is a posting listed with no live vacancy behind it, judged
 * from cheap signals. The dashboard shows the verdict, and no gate reads it.
 */
import { config } from './config.js';
import { getDb } from './db.js';
import { daysSincePosted, postedAt } from './format-date.js';
import { MIN_PARSED_DESCRIPTION_CHARS } from './health/page-kind.js';
import * as fmt from './log-formats.js';
import { askGhostModel, type ModelSays } from './ghost-model.js';
import { CLOSED_SKIP_REASON, JOB_STATUS } from './types.js';
import type { JobFacts } from './types.js';

export const GHOST_VERDICT = { ghost: 'ghost', clear: 'clear', unknown: 'unknown' } as const;
export type GhostVerdict = (typeof GHOST_VERDICT)[keyof typeof GHOST_VERDICT];

/** Every signal, in the order a verdict lists them. */
export const GHOST_SIGNALS = [
  'closed',
  'intermediary',
  'reposted',
  'stale',
  'evergreen',
  'template',
  'sibling',
  'newUrl',
  'model',
] as const;
export type GhostSignalId = (typeof GHOST_SIGNALS)[number];

/** A job on record that a signal names. */
export interface GhostJob {
  id: number;
  title: string;
}

export interface GhostSignal {
  id: GhostSignalId;
  detail?: string;
  /** How many times the evidence came, when more than once: earlier listings, later addresses. */
  count?: number;
  /** The jobs the evidence names, which the job page links: a sibling's other listings. */
  jobs?: GhostJob[];
  /** The model's answer, kept either way; only a ghost answer weighs. */
  says?: ModelSays;
}

export interface GhostAssessment {
  verdict: GhostVerdict;
  signals: GhostSignal[];
}

// A signal counts alone when it says the posting is not a search: it closed within
// days, the poster hires for someone else, it is old, or it says so itself.
const WEIGHT: Record<GhostSignalId, number> = {
  closed: 2,
  intermediary: 2,
  reposted: 1,
  stale: 2,
  evergreen: 2,
  template: 1,
  sibling: 1,
  newUrl: 1,
  model: 2,
};
const GHOST_SCORE = 2;
// A second address counts twice: relisted once may be a copy, twice is on purpose. Earlier
// listings count once and never alone: checked live 2026-10-09, most were an employer's other teams.
const REPEATS_COUNTED: Partial<Record<GhostSignalId, number>> = { newUrl: 2 };

const weightOf = (signal: GhostSignal): number =>
  signal.says === 'real'
    ? 0
    : WEIGHT[signal.id] * Math.min(signal.count ?? 1, REPEATS_COUNTED[signal.id] ?? 1);

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const STALE_DAYS = 30;
// Surveyed 2026-09-23: a quarter of the LinkedIn postings sent in three days had
// closed within one or two days of going up. A search does not end that fast.
const CLOSED_FAST_MS = 3 * DAY_MS;
// A second look waits until the posting had time to close, and comes once a day.
const RECHECK_AFTER_MS = 2 * HOUR_MS;
const RECHECK_EVERY_MS = 20 * HOUR_MS;
// A same-day copy is the posting in another location, not a repost.
const SIBLING_DAYS = { min: 1, max: 60 };
// A second address within days is often the same listing reached another way.
const RELISTED_MIN_DAYS = 3;

// Measured 2026-09-23, the label sat within 204 chars on every page that had one.
// Further down, a board lists other postings with labels of their own.
const REPOST_HEAD_CHARS = 600;
const REPOSTED_POSTED = /^\s*reposted\b/i;
// No leading \b, because Wellfound runs the label into the word before it.
// Its pages read "Full TimeReposted: today".
const REPOSTED_TEXT =
  /reposted:?\s+(?:today|yesterday|just now|\d+\s+(?:second|minute|hour|day|week|month|year)s?\s+ago)\b/i;

// On record, these matched only postings that said they were no live vacancy (9 of 9).
// Broader phrases matched careers-page chrome and privacy text instead.
const EVERGREEN = [
  /\balways accepting applications\b/i,
  /\bnot an? (?:single )?(?:live|active|open|current) (?:vacancy|opening|position|role)\b/i,
  /\bnot (?:actively|currently) (?:hiring|recruiting) for (?:this|the) (?:role|position)\b/i,
  /\b(?:is|are)n[’']?t any (?:immediate|current) (?:positions?|openings?|vacanc(?:y|ies)|roles?)\b/i,
  /\b(?:have|has) no (?:open|current) (?:positions|openings|vacancies|roles)\b/i,
  /\b(?:pipeline|evergreen) (?:requisition|req|role|position|posting|opening)s?\b/i,
  /\bevergreen talent\b/i,
  /\bbuilding (?:a|our) talent (?:pool|pipeline|bench)\b/i,
  /\b(?:part of|for) our (?:ongoing |future )?(?:\w+ )?talent (?:pool|pipeline|bench)\b/i,
  /\bgeneral application\b/i,
];

// The poster hires for someone else: a board or agency relaying a role, or an
// employer it leaves unnamed. On record these matched boards and agencies only.
const INTERMEDIARY = [
  /\b(?:listed|posted|hiring|recruiting|advertised) on behalf of\b/i,
  /\bon behalf of (?:a|an|our|its|their|one of our) (?:\w+ ){0,3}(?:client|partner|customer)s?\b/i,
  /\bour (?:client|partner)(?: company)? (?:is|are|,|:|–|-|needs|seeks|wants|has)\b/i,
  /\b(?:for|with) (?:one of )?our (?:client|partner)s?,? (?:a|an)(?=\s)/i,
  /\b(?:a|an|this) (?:[\w-]+ ){0,3}(?:company|startup|start-up|scale-up|scaleup|organisation|organization|firm|employer|team|business|provider|leader|brand|agency|studio|bank|fintech|saas|platform) (?:is|are) (?:currently |now |actively )?(?:seeking|looking|hiring|searching|recruiting)\b/i,
  /\bwe(?:'re| are) (?:partnering|partnered|working|collaborating|teaming up) with (?:a|an)(?=\s)/i,
  /\bwe(?:'re| are) (?:hiring|recruiting) (?:for|on behalf of) (?:a|an|our|one of)(?=\s)/i,
  /\b(?:talent|freelance|developer|engineering) (?:marketplace|network|platform) that (?:connects|matches)\b/i,
  /\bthe marketplace that connects\b/i,
  /\bwe (?:connect|match) (?:you|top|the best|talented|vetted|senior)\b/i,
  /\bmanages? all applications\b/i,
];

// What LinkedIn's posting generator writes, copied as-is to other boards too.
const TEMPLATE_HEADINGS = [/\bCompany Description\b/, /\bRole Description\b/, /\bQualifications\b/];

const SENIORITY = /\b(?:senior|sr|junior|jr|lead|staff|principal|mid|middle)\b/g;

/** One role however a board spells it: "Senior Front End Developer" is "frontend engineer". */
export function titleKey(title: string): string {
  // Bold and other styled letters (𝗙𝗿𝗼𝗻𝘁) fold to plain ones; [^a-z0-9] would erase them.
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\bfront[\s-]*end\b/g, 'frontend')
    .replace(/\bback[\s-]*end\b/g, 'backend')
    .replace(/\bfull[\s-]*stack\b/g, 'fullstack')
    .replace(/\bdeveloper\b/g, 'engineer')
    .replace(SENIORITY, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** A job as the check sees it: the row's own columns, and when it reached us. */
export interface GhostSubject {
  site: string;
  title: string | null;
  company: string | null;
  createdAt: number;
  facts: JobFacts;
}

const hasParsedDescription = (facts: JobFacts): boolean =>
  (facts.description?.length ?? 0) >= MIN_PARSED_DESCRIPTION_CHARS;

/** The body the gates read: the parsed description, else the page text. */
const bodyOf = (facts: JobFacts): string =>
  hasParsedDescription(facts) ? (facts.description ?? '') : facts.text;

/** The relevance gate's own floor: below it the page is too thin to judge. */
const isReadable = (facts: JobFacts): boolean =>
  hasParsedDescription(facts) || facts.text.length >= config.relevanceMinChars;

/** A vouched-for entry has no page to read, and a bot wall's page is the wall. */
const hasNoPage = (facts: JobFacts): boolean => Boolean(facts.skipClassification || facts.botWall);

/** The posting was found closed at `at`, within days of its going up. */
function closedFast(facts: JobFacts, createdAt: number, at: number): GhostSignal | null {
  const posted = postedAt(facts.posted, createdAt);
  if (posted === null || at - posted > CLOSED_FAST_MS) return null;
  const hours = Math.max(1, Math.ceil((at - posted) / HOUR_MS));
  return { id: 'closed', detail: `within ${hours} hour${hours === 1 ? '' : 's'} of posting` };
}

/** The first look found it closed already: the source's reader said so. */
const closedAtFirstLook = (job: GhostSubject): GhostSignal | null =>
  job.facts.skipReason === CLOSED_SKIP_REASON
    ? closedFast(job.facts, job.createdAt, job.createdAt)
    : null;

function firstMatch(body: string, phrases: RegExp[]): string | null {
  for (const phrase of phrases) {
    const found = body.match(phrase)?.[0];
    if (found) return found;
  }
  return null;
}

function intermediary(body: string): GhostSignal | null {
  const found = firstMatch(body, INTERMEDIARY);
  return found ? { id: 'intermediary', detail: found } : null;
}

function reposted(facts: JobFacts): GhostSignal | null {
  if (facts.posted && REPOSTED_POSTED.test(facts.posted)) {
    return { id: 'reposted', detail: facts.posted.trim() };
  }
  const label = facts.text.slice(0, REPOST_HEAD_CHARS).match(REPOSTED_TEXT)?.[0];
  return label ? { id: 'reposted', detail: label } : null;
}

/** Measured to when the job reached us: a backfilled row is months old today. */
function stale(facts: JobFacts, createdAt: number): GhostSignal | null {
  const days = daysSincePosted(facts.posted, createdAt);
  return days !== null && days >= STALE_DAYS ? { id: 'stale', detail: `${days} days` } : null;
}

function evergreen(body: string): GhostSignal | null {
  const found = firstMatch(body, EVERGREEN);
  return found ? { id: 'evergreen', detail: found } : null;
}

const template = (body: string): GhostSignal | null =>
  TEMPLATE_HEADINGS.every((heading) => heading.test(body)) ? { id: 'template' } : null;

/**
 * The same role at the same company, listed by the same site days before, each
 * time counted. An earlier page with no parsed body is not a listing we read.
 */
function sibling(job: GhostSubject): GhostSignal | null {
  const key = job.title ? titleKey(job.title) : '';
  if (!key || !job.company?.trim()) return null;
  const earlier = getDb()
    .prepare(
      `SELECT id, title FROM jobs
       WHERE site = ? AND lower(trim(company)) = lower(trim(?)) AND created_at BETWEEN ? AND ?
         AND length(json_extract(facts, '$.description')) >= ?
       ORDER BY id`,
    )
    .all(
      job.site,
      job.company,
      job.createdAt - SIBLING_DAYS.max * DAY_MS,
      job.createdAt - SIBLING_DAYS.min * DAY_MS,
      MIN_PARSED_DESCRIPTION_CHARS,
    ) as Array<{ id: number; title: string | null }>;
  const jobs = earlier.filter(
    (row): row is GhostJob => row.title !== null && titleKey(row.title) === key,
  );
  return jobs.length === 0 ? null : siblingSignal(jobs);
}

/** The signal naming `jobs` as the posting's other listings, each counted. */
function siblingSignal(jobs: GhostJob[]): GhostSignal {
  const detail = jobs.map((job) => `#${job.id} ${job.title}`).join(', ');
  return jobs.length > 1
    ? { id: 'sibling', detail, count: jobs.length, jobs }
    : { id: 'sibling', detail, jobs };
}

const byOrder = (a: GhostSignal, b: GhostSignal): number =>
  GHOST_SIGNALS.indexOf(a.id) - GHOST_SIGNALS.indexOf(b.id);

function verdictOf(facts: JobFacts, score: number): GhostVerdict {
  if (hasNoPage(facts)) return GHOST_VERDICT.unknown;
  if (score >= GHOST_SCORE) return GHOST_VERDICT.ghost;
  return isReadable(facts) ? GHOST_VERDICT.clear : GHOST_VERDICT.unknown;
}

function judge(facts: JobFacts, signals: GhostSignal[]): GhostAssessment {
  const score = signals.reduce((sum, signal) => sum + weightOf(signal), 0);
  return { verdict: verdictOf(facts, score), signals: [...signals].sort(byOrder) };
}

/** The verdict on a job from its own facts and what its site listed before it. */
export function assessGhost(job: GhostSubject): GhostAssessment {
  if (hasNoPage(job.facts)) return judge(job.facts, []);
  const body = bodyOf(job.facts);
  const found = [
    closedAtFirstLook(job),
    intermediary(body),
    reposted(job.facts),
    stale(job.facts, job.createdAt),
    evergreen(body),
    template(body),
    sibling(job),
  ];
  return judge(
    job.facts,
    found.filter((signal): signal is GhostSignal => signal !== null),
  );
}

// ── The store: jobs.ghost, jobs.ghost_signals and jobs.rechecked_at ──────────

export interface GhostColumns {
  ghost: GhostVerdict | null;
  ghost_signals: string | null;
}

/** Null for a row from before the check, until the backfill reaches it. */
export function readGhost(row: GhostColumns): GhostAssessment | null {
  if (!row.ghost) return null;
  return { verdict: row.ghost, signals: JSON.parse(row.ghost_signals ?? '[]') as GhostSignal[] };
}

export const toGhostColumns = (assessment: GhostAssessment): [GhostVerdict, string] => [
  assessment.verdict,
  JSON.stringify(assessment.signals),
];

export function ghostOf(jobId: number): GhostAssessment | null {
  const row = getDb().prepare('SELECT ghost, ghost_signals FROM jobs WHERE id = ?').get(jobId) as
    | GhostColumns
    | undefined;
  return row ? readGhost(row) : null;
}

export function noteGhost(url: string, assessment: GhostAssessment): void {
  if (assessment.verdict !== GHOST_VERDICT.ghost) return;
  fmt.ghostAssessed.log({ url, signals: assessment.signals.map((signal) => signal.id) });
}

function writeGhost(id: number, assessment: GhostAssessment): void {
  getDb()
    .prepare('UPDATE jobs SET ghost = ?, ghost_signals = ? WHERE id = ?')
    .run(...toGhostColumns(assessment), id);
}

interface SubjectRow extends GhostColumns {
  id: number;
  site: string;
  url: string;
  title: string | null;
  company: string | null;
  created_at: number;
  facts: string;
}

const SUBJECT_COLUMNS = 'id, site, url, title, company, created_at, facts, ghost, ghost_signals';

const subjectRow = (id: number): SubjectRow | undefined =>
  getDb().prepare(`SELECT ${SUBJECT_COLUMNS} FROM jobs WHERE id = ?`).get(id) as
    | SubjectRow
    | undefined;

const subjectOf = (row: SubjectRow): GhostSubject => ({
  site: row.site,
  title: row.title,
  company: row.company,
  createdAt: row.created_at,
  facts: JSON.parse(row.facts) as JobFacts,
});

/** The site that listed `into` listed the posting again, under a new address, days later. */
function relisted(from: SubjectRow, into: SubjectRow): GhostSignal | null {
  const days = Math.floor((from.created_at - into.created_at) / DAY_MS);
  if (from.site !== into.site || days < RELISTED_MIN_DAYS) return null;
  return { id: 'newUrl', detail: `${from.url}, ${days} days later` };
}

const firstOfEach = (signals: GhostSignal[]): GhostSignal[] =>
  signals.filter((signal, i) => signals.findIndex((s) => s.id === signal.id) === i);

/** Each later address counts: the second relisting makes the signal count twice. */
function withRelisting(signals: GhostSignal[], found: GhostSignal | null): GhostSignal[] {
  if (!found) return signals;
  const prior = signals.find((signal) => signal.id === 'newUrl');
  if (!prior) return [...signals, found];
  const again = { ...found, count: (prior.count ?? 1) + 1 };
  return signals.map((signal) => (signal === prior ? again : signal));
}

/**
 * `from` merges into `into` as another address of one posting, so its signals are
 * the posting's too. The sibling stays behind, because it named `into` itself.
 */
export function mergeGhost(fromId: number, intoId: number): void {
  const from = subjectRow(fromId);
  const into = subjectRow(intoId);
  if (!from || !into) return;
  const subject = subjectOf(into);
  const own = readGhost(into) ?? assessGhost(subject);
  const carried = (readGhost(from)?.signals ?? []).filter((signal) => signal.id !== 'sibling');
  const assessment = judge(
    subject.facts,
    withRelisting(firstOfEach([...own.signals, ...carried]), relisted(from, into)),
  );
  writeGhost(intoId, assessment);
  noteGhost(into.url, assessment);
}

/** Job `id` names `otherId` among its siblings, once, and is judged again with it. */
function addSibling(id: number, otherId: number): void {
  const row = subjectRow(id);
  const other = subjectRow(otherId);
  if (!row || !other) return;
  const subject = subjectOf(row);
  const own = readGhost(row) ?? assessGhost(subject);
  const prior = own.signals.find((signal) => signal.id === 'sibling');
  if (prior?.jobs?.some((job) => job.id === otherId)) return;
  const jobs = [...(prior?.jobs ?? []), { id: otherId, title: other.title ?? other.url }];
  const others = own.signals.filter((signal) => signal !== prior);
  const assessment = judge(subject.facts, [...others, siblingSignal(jobs)]);
  writeGhost(id, assessment);
  noteGhost(row.url, assessment);
}

/**
 * Jobs kept apart whose text fingerprints alike are one posting listed for another place,
 * arrangement or channel: each names the other as a sibling. Returns the jobs named.
 */
export function recordSiblings(jobId: number, otherIds: Iterable<number>): number[] {
  const others = [...new Set(otherIds)].filter((id) => id !== jobId);
  getDb().transaction(() => {
    for (const otherId of others) {
      addSibling(jobId, otherId);
      addSibling(otherId, jobId);
    }
  })();
  return others;
}

/**
 * A second look at the posting: `closed`, or still open. The look is dated either
 * way, and a closure within days of posting joins the verdict.
 */
export function recordRecheck(
  id: number,
  closed: boolean,
  now = Date.now(),
): GhostAssessment | null {
  const row = subjectRow(id);
  if (!row) return null;
  return getDb().transaction((): GhostAssessment => {
    getDb().prepare('UPDATE jobs SET rechecked_at = ? WHERE id = ?').run(now, id);
    const subject = subjectOf(row);
    const own = readGhost(row) ?? assessGhost(subject);
    const found = closed ? closedFast(subject.facts, row.created_at, now) : null;
    if (!found) return own;
    const assessment = judge(subject.facts, firstOfEach([...own.signals, found]));
    writeGhost(id, assessment);
    noteGhost(row.url, assessment);
    return assessment;
  })();
}

/**
 * The model's answer on job `id`, asked from the job page and kept beside the signals; a ghost
 * answer joins the verdict, a real one is shown. Null for no such job; throws what the model did.
 */
export async function checkGhostByModel(id: number): Promise<GhostAssessment | null> {
  const row = subjectRow(id);
  if (!row) return null;
  const subject = subjectOf(row);
  const check = await askGhostModel(subject.facts);
  const own = readGhost(row) ?? assessGhost(subject);
  const others = own.signals.filter((signal) => signal.id !== 'model');
  const assessment = judge(subject.facts, [
    ...others,
    { id: 'model', detail: check.reason, says: check.says },
  ]);
  writeGhost(id, assessment);
  noteGhost(row.url, assessment);
  return assessment;
}

export interface RecheckCandidate {
  id: number;
  url: string;
}

/**
 * Notified postings of `site` a look now could still find closed within days of
 * going up, not looked at for a day and not found closed yet.
 */
export function listRecheckCandidates(site: string, now = Date.now()): RecheckCandidate[] {
  const rows = getDb()
    .prepare(
      `SELECT ${SUBJECT_COLUMNS} FROM jobs
       WHERE site = ? AND status IN (?, ?) AND created_at BETWEEN ? AND ?
         AND (rechecked_at IS NULL OR rechecked_at <= ?)
       ORDER BY created_at`,
    )
    .all(
      site,
      JOB_STATUS.passed,
      JOB_STATUS.geo,
      now - CLOSED_FAST_MS,
      now - RECHECK_AFTER_MS,
      now - RECHECK_EVERY_MS,
    ) as SubjectRow[];
  return rows
    .filter((row) => !readGhost(row)?.signals.some((signal) => signal.id === 'closed'))
    .filter((row) => closedFast(subjectOf(row).facts, row.created_at, now) !== null)
    .map(({ id, url }) => ({ id, url }));
}

/** Assesses every row from before the check, oldest first, each from when it reached us. */
/**
 * Stored ghosts whose signals no longer reach the score under today's weights, judged again
 * from those signals: a fresh assessment would lose a second look's `closed` and a merge's `newUrl`.
 */
export function rejudgeGhosts(): { cleared: number } {
  const db = getDb();
  const rows = db
    .prepare(`SELECT ${SUBJECT_COLUMNS} FROM jobs WHERE ghost = ? ORDER BY id`)
    .all(GHOST_VERDICT.ghost) as SubjectRow[];
  const cleared = db.transaction(() =>
    rows.filter((row) => {
      const assessment = judge(subjectOf(row).facts, readGhost(row)?.signals ?? []);
      if (assessment.verdict === GHOST_VERDICT.ghost) return false;
      writeGhost(row.id, assessment);
      return true;
    }),
  )();
  return { cleared: cleared.length };
}

export function backfillGhosts(): { assessed: number; ghosts: number } {
  const db = getDb();
  const rows = db
    .prepare(`SELECT ${SUBJECT_COLUMNS} FROM jobs WHERE ghost IS NULL ORDER BY id`)
    .all() as SubjectRow[];
  const verdicts = db.transaction(() =>
    rows.map((row) => {
      const assessment = assessGhost(subjectOf(row));
      writeGhost(row.id, assessment);
      return assessment.verdict;
    }),
  )();
  return {
    assessed: rows.length,
    ghosts: verdicts.filter((verdict) => verdict === GHOST_VERDICT.ghost).length,
  };
}
