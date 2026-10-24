import { jsonrepair } from 'jsonrepair';
import { config } from './config.js';
import {
  askModelAnswer,
  CreditExhaustedError,
  llmInUse,
  ModelRefusedError,
  modelUserContent,
} from './llm.js';
import * as fmt from './log-formats.js';
import { mergedPromptConfigured } from './merged-prompt.js';

// A careers page with no board handler: its <h1> may be a banner and its JSON-LD company an
// email (cplusoft, 2026-10-24). The gates read the page text; this step only names the job.

/** Names only: asked for its cut of the posting too, the model lost 3 of 27 remote roles (./CLAUDE.md). */
export const JOB_NAMES_PROMPT = `You are given the text of a web page from a company's careers site. It holds one job posting plus leftover site text (cookie notices, other openings, company blurbs).
Return ONE JSON object: {"title": <the role's title as the posting states it, without the site's name>, "company": <the hiring company's name, never an email address; null if not stated>}`;

// The pre-screen's bound: a stalled names call must not hold the job for LLM_TIMEOUT_MS.
const JOB_NAMES_TIMEOUT_MS = 15_000;
// Two short names; a reasoning model past this is cut and fails open.
const JOB_NAMES_MAX_TOKENS = 200;

// An alias, not an interface, so it satisfies the log entries' Record<string, unknown>.
export type JobNames = { title?: string; company?: string };

// A refused model or key gets the same answer every time, so the step waits for a restart.
let isJobNamesDisabled = false;

export function resetJobNamesForTests(): void {
  isJobNamesDisabled = false;
}

const textField = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

function parseObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(jsonrepair(raw));
    const isObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
    return isObject ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The whole answer, else the first `{` onward that repairs into an object: a reasoning model writes prose with braces first. */
function findAnswerObject(raw: string): Record<string, unknown> | null {
  const starts = [...raw.matchAll(/\{/g)].map((m) => m.index);
  for (const start of [0, ...starts]) {
    const fields = parseObject(raw.slice(start));
    if (fields) return fields;
  }
  return null;
}

/** Pure. Null when nothing parses or both names are blank. */
export function parseJobNames(raw: string): JobNames | null {
  const fields = findAnswerObject(raw);
  const title = textField(fields?.title);
  const company = textField(fields?.company);
  if (!title && !company) return null;
  return { title, company };
}

export const isJobNamesConfigured = (): boolean =>
  config.openrouter.apiKey.length > 0 &&
  config.openrouter.extractModel.trim().length > 0 &&
  mergedPromptConfigured() &&
  llmInUse();

function handleFailure(url: string, err: unknown): null {
  const error = err instanceof Error ? err.message : String(err);
  // Credit comes back with a top-up, and the main model holds the queue meanwhile; an unknown
  // model or a rejected key would fail on every page until restart.
  const isLasting = err instanceof ModelRefusedError && !(err instanceof CreditExhaustedError);
  if (isLasting) isJobNamesDisabled = true;
  fmt.scraperJobNamesFailed.log({ url, error, isOff: isJobNamesDisabled });
  return null;
}

/** The job's title and company read off a page no board handler knows. Null when off or on any failure. */
export async function extractJobNames(url: string, pageText: string): Promise<JobNames | null> {
  if (isJobNamesDisabled || !isJobNamesConfigured()) return null;
  try {
    // Not model-health's noteModelError: this model's outage must not hold the queue.
    const answer = await askModelAnswer(JOB_NAMES_PROMPT, modelUserContent(pageText), {
      model: config.openrouter.extractModel.trim(),
      timeoutMs: JOB_NAMES_TIMEOUT_MS,
      maxTokens: JOB_NAMES_MAX_TOKENS,
    });
    const names = parseJobNames(answer.content);
    if (!names) return handleFailure(url, `unusable answer: ${answer.content.slice(0, 120)}`);
    fmt.scraperJobNames.log({ url, ...names, cost: answer.cost });
    return names;
  } catch (err) {
    return handleFailure(url, err);
  }
}
