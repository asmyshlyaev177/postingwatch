import type { ApplyQuestion } from './apply-questions.js';

export type WorkType = 'remote' | 'hybrid' | 'on-site';

export interface SiteConfig {
  /** Unique key derived from the filename (e.g. "linkedin-jobs") */
  key: string;
  /** Human-readable name from frontmatter */
  name: string;
  /** Page URL to open */
  url: string;
  /** Whether this site is active */
  enabled: boolean;
  /** Scopes what the browser extractor sees. Defaults to "body". */
  selector?: string;
  /** Post-navigation wait (ms), for SPAs that need render time. */
  waitMs?: number;
}

export interface Entry {
  /** Stable, unique identifier for de-duplication */
  id: string;
  title?: string;
  url?: string;
  company?: string;
  description?: string;
  [key: string]: unknown;
}

/** One site's share of a notification digest. */
export interface SiteResult {
  site: SiteConfig;
  newEntries: Entry[];
  error?: string;
  /** Set when the site redirected to a login/auth page instead of serving content. */
  authRequired?: boolean;
  /** Set when the site is behind a bot/CAPTCHA challenge that could not be bypassed. */
  botBlocked?: boolean;
  /** The URL the browser actually landed on (may differ from site.url on auth redirect). */
  landedUrl?: string;
}

/**
 * What a source knows about one posting. Facts only: the classifier applies
 * every policy. `jobFacts` in packages/api/src/contract.ts asserts the same shape.
 */
export interface JobFacts {
  /** The link as listed; the dedup key. */
  url: string;
  /** Where the fetch landed, when it differs from `url`. */
  resolvedUrl?: string;
  /** The board's host, the extension's LinkedIn postings included: `www.linkedin.com`. */
  site: string;
  /** The fetcher handler that read the page; `GENERIC_HANDLER` means no board handler knew it. */
  handler?: string;
  title?: string;
  company?: string;
  /** Raw posting-date text, parsed at classification. */
  posted?: string;
  /** Handler-parsed body as markdown (`@postingwatch/core/html-markdown`); the LLM input when 200+ chars. */
  description?: string;
  /** Visible page text, a line per block; the fallback LLM input and the keyword screen. */
  text: string;
  /** Handler-parsed location. Absent when the source could not tell. */
  location?: string;
  /** Every arrangement the posting offers: "Onsite or remote" is both. Absent when unknown. */
  workTypes?: WorkType[];
  /** The site always shows the arrangement (LinkedIn), so an unknown one is a mismatch. */
  workTypeSkipUnknown?: boolean;
  /** The employer's own apply-form questions, read from the vendor; where many say who may apply. */
  applyQuestions?: ApplyQuestion[];
  /** A handler's own reason to skip before classification ("142 applicants"). */
  skipReason?: string;
  /** The source vouches for the entry as-is: no detail page, no gates. */
  skipClassification?: boolean;
  /** The page was a bot wall, not the posting. */
  botWall?: BotWallKind;
  networkIdleTimedOut?: boolean;
}

/** The handler of a page no board handler claims: its JSON-LD description is often one paragraph, so the gates read the page text (./CLAUDE.md). */
export const GENERIC_HANDLER = 'generic';

/** A check a person or the solver can clear, or a refusal nothing clears. */
export const BOT_WALL_KINDS = ['challenge', 'block'] as const;
export type BotWallKind = (typeof BOT_WALL_KINDS)[number];

/** The API's zod schemas assert this against the types they mirror, so a field added on one side
 *  fails to compile. Mutual assignability is not enough: an extra optional field passes it both ways. */
export type SameShape<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
/** `assertSameShape<A, B>(true)` compiles only while the two shapes agree. */
export function assertSameShape<A, B>(_isSame: SameShape<A, B>): void {}

export const GHOST_VERDICT = { ghost: 'ghost', clear: 'clear', unknown: 'unknown' } as const;
export type GhostVerdict = (typeof GHOST_VERDICT)[keyof typeof GHOST_VERDICT];

/** Every ghost signal, in the order a verdict lists them. */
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

/** What the model answers when asked whether a posting is a ghost. */
export const MODEL_SAYS = ['ghost', 'real'] as const;
export type ModelSays = (typeof MODEL_SAYS)[number];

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

/** The skip reason LinkedIn's readers give a posting that stopped taking applications. */
export const CLOSED_SKIP_REASON = 'closed';

export const JOB_STATUS = {
  pending: 'pending',
  processing: 'processing',
  passed: 'passed',
  dropped: 'dropped',
  /** Matched everything but the employer hires only out of reach. Withheld, not dropped. */
  geo: 'geo',
  failed: 'failed',
} as const;

export type JobStatus = (typeof JOB_STATUS)[keyof typeof JOB_STATUS];

/** What classification learned about a posting. `reason` is a drop reason or the geo reason. */
interface Verdict {
  reason?: string;
  title?: string;
  company?: string;
  posted?: string;
  locations?: string[];
  /** Jobs whose text matched, now naming this one as a sibling: their rows changed too. */
  siblings?: number[];
}

/** Where classification left a job: settled, or found to be another address of a job on record. */
export type ClassifyOutcome =
  | ({ status: 'passed' | 'dropped' | 'geo' } & Verdict)
  | ({ status: 'duplicate'; duplicateOf: number } & Verdict);

export type SettledOutcome = Exclude<ClassifyOutcome, { status: 'duplicate' }>;
