/**
 * A cheap decision model asked before the main model. It drops a posting only when it is sure a
 * gate fails; anything else, a failed call included, falls through to the main model unchanged.
 */
import { config } from './config.js';
import { log } from './debug.js';
import * as fmt from './log-formats.js';
import { fillPromptPlaceholders, mergedPromptConfigured } from './merged-prompt.js';
import {
  DEFAULT_PRESCREEN_QUESTIONS,
  PRESCREEN_FIELDS,
  parsePrescreenPrompt,
} from './prescreen-prompt.js';
import type { PrescreenField, PrescreenQuestionTexts } from './prescreen-prompt.js';

export { PRESCREEN_FIELDS };
export type { PrescreenField };

export interface PrescreenQuestion {
  type: 'noul';
  instructions: string;
  criteria: { true: string; false: string };
}
export type PrescreenQuestions = Record<PrescreenField, PrescreenQuestion>;
/** P(yes) per field. */
export type PrescreenAnswers = Record<PrescreenField, number>;
export interface PrescreenDrop {
  field: PrescreenField;
  probability: number;
}
export interface PrescreenGates {
  isRemote: boolean;
  requiresOtherLanguage: boolean;
  belowMinSalary: boolean;
}

/** Thresholds: a field drops when P(yes) is below `below` or above `above`. */
export const PRESCREEN_DROP: Record<PrescreenField, { below?: number; above?: number }> = {
  // 2026-10-18, 321 postings: the one real job lost (three paragraphs of company blurb first)
  // scored 0.05, and no threshold separates it.
  isJob: { below: 0.1 },
  // Lowest real remote job scored 0.25, highest onsite 0.35: no clean cut, so drop only the sure.
  isRemote: { below: 0.15 },
  // Highest posting without the restriction: gov 0.51, language 0.05, salary 0.09.
  requiresGovEligibility: { above: 0.8 },
  requiresOtherLanguage: { above: 0.8 },
  belowMinSalary: { above: 0.8 },
};

// p90 measured 0.4 s on 2026-10-18; a slow answer is worth less than the main-model call it precedes.
const PRESCREEN_TIMEOUT_MS = 15_000;
// The key, the credit or the endpoint itself is missing (e.g. an OPENROUTER_URL that is not
// OpenRouter): asking again cannot help. A 400 is one posting's body and is retried on the next.
const DISABLING_STATUSES = new Set([401, 402, 404]);
/** The classify switch each field follows; null means the gate is always on. */
const GATE_SWITCH: Record<PrescreenField, keyof PrescreenGates | null> = {
  isJob: null,
  isRemote: 'isRemote',
  requiresGovEligibility: null,
  requiresOtherLanguage: 'requiresOtherLanguage',
  belowMinSalary: 'belowMinSalary',
};

let isPrescreenDisabled = false;
// One entry: the text changes only on a settings save, and a stale entry costs one parse.
let parsedPrompt: { text: string; questions: PrescreenQuestionTexts } | null = null;

export function resetPrescreenForTests(): void {
  isPrescreenDisabled = false;
  parsedPrompt = null;
}

function parseConfiguredPrompt(text: string): PrescreenQuestionTexts {
  if (text.trim() === '') return DEFAULT_PRESCREEN_QUESTIONS;
  try {
    return parsePrescreenPrompt(text);
  } catch (err) {
    // The schema refuses this on save, but an environment variable reaches config unchecked.
    log(
      `[prescreen] PRESCREEN_PROMPT unusable, asking the shipped questions: ${String(err)}`,
      'warn',
    );
    return DEFAULT_PRESCREEN_QUESTIONS;
  }
}

function getConfiguredQuestions(): PrescreenQuestionTexts {
  const text = config.prescreenPrompt;
  if (parsedPrompt?.text !== text) parsedPrompt = { text, questions: parseConfiguredPrompt(text) };
  return parsedPrompt.questions;
}

/** Placeholders filled from config the same way buildMergedPrompt does; `source` defaults to PRESCREEN_PROMPT. */
export function buildPrescreenQuestions(source?: PrescreenQuestionTexts): PrescreenQuestions {
  const texts = source ?? getConfiguredQuestions();
  const entries = PRESCREEN_FIELDS.map((field): [PrescreenField, PrescreenQuestion] => {
    const { instructions, criteria } = texts[field];
    return [
      field,
      {
        type: 'noul',
        instructions: fillPromptPlaceholders(instructions),
        criteria: {
          true: fillPromptPlaceholders(criteria.true),
          false: fillPromptPlaceholders(criteria.false),
        },
      },
    ];
  });
  return Object.fromEntries(entries) as PrescreenQuestions;
}

function getDecisionsUrl(url: string): string {
  const base = url.replace(/\/$/, '').replace(/\/v1\/chat\/completions$/, '');
  return `${base}/alpha/decisions`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readProbability(answers: Record<string, unknown>, field: PrescreenField): number | null {
  const answer = answers[field];
  const probability = isRecord(answer) ? answer.noul : undefined;
  if (typeof probability !== 'number' || probability < 0 || probability > 1) return null;
  return probability;
}

/** The provider's JSON is untrusted: every field present and a probability, or nothing. */
function parseDecisions(body: unknown): { answers: PrescreenAnswers; cost: number } | null {
  if (!isRecord(body) || !isRecord(body.answers)) return null;
  const answers: Partial<PrescreenAnswers> = {};
  for (const field of PRESCREEN_FIELDS) {
    const probability = readProbability(body.answers, field);
    if (probability === null) return null;
    answers[field] = probability;
  }
  const cost = isRecord(body.usage) && typeof body.usage.cost === 'number' ? body.usage.cost : 0;
  return { answers: answers as PrescreenAnswers, cost };
}

function describeBody(body: unknown): string {
  const error = isRecord(body) ? body.error : undefined;
  if (isRecord(error) && typeof error.message === 'string') return error.message;
  return `unusable answers: ${JSON.stringify(body).slice(0, 200)}`;
}

function handleHttpFailure(status: number, detail: string): void {
  if (!DISABLING_STATUSES.has(status)) {
    log(`[prescreen] HTTP ${status}, asking the main model: ${detail}`, 'warn');
    return;
  }
  isPrescreenDisabled = true;
  log(`[prescreen] HTTP ${status}, off until restart: ${detail}`, 'warn');
}

async function readDecisions(
  response: Response,
): Promise<{ answers: PrescreenAnswers; cost: number } | null> {
  if (!response.ok) {
    handleHttpFailure(response.status, (await response.text()).slice(0, 200));
    return null;
  }
  const body: unknown = await response.json();
  const parsed = parseDecisions(body);
  if (!parsed) log(`[prescreen] asking the main model: ${describeBody(body)}`, 'warn');
  return parsed;
}

/** One request. Null on any failure (transport, non-2xx, error body, malformed or missing answers, timeout). */
export async function askPrescreen(
  pageText: string,
  options: {
    questions?: PrescreenQuestions;
    model?: string;
    url?: string;
    apiKey?: string;
    timeoutMs?: number;
  } = {},
): Promise<{ answers: PrescreenAnswers; cost: number } | null> {
  if (isPrescreenDisabled) return null;
  const { url, apiKey, prescreenModel } = config.openrouter;
  const body = {
    model: options.model ?? prescreenModel,
    state: { posting: pageText.slice(0, config.llm.maxPageChars) },
    questions: options.questions ?? buildPrescreenQuestions(),
  };
  try {
    const response = await fetch(getDecisionsUrl(options.url ?? url), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.apiKey ?? apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? PRESCREEN_TIMEOUT_MS),
    });
    return await readDecisions(response);
  } catch (err) {
    log(`[prescreen] request failed, asking the main model: ${String(err)}`, 'warn');
    return null;
  }
}

const isGateActive = (field: PrescreenField, gates: PrescreenGates): boolean => {
  const gate = GATE_SWITCH[field];
  return gate === null || gates[gate];
};

function crossesThreshold(field: PrescreenField, probability: number): boolean {
  const { below, above } = PRESCREEN_DROP[field];
  return (
    (below !== undefined && probability < below) || (above !== undefined && probability > above)
  );
}

/** Pure. First field in gate order whose threshold is crossed, skipping inactive gates; null when nothing drops. */
export function prescreenVerdict(
  answers: PrescreenAnswers,
  gates: PrescreenGates,
): PrescreenDrop | null {
  const field = PRESCREEN_FIELDS.find(
    (candidate) =>
      isGateActive(candidate, gates) && crossesThreshold(candidate, answers[candidate]),
  );
  return field === undefined ? null : { field, probability: answers[field] };
}

/** True when the pre-screen is configured: a model name, an API key, and MERGED_PROMPT set. */
export function prescreenConfigured(): boolean {
  const { prescreenModel, apiKey } = config.openrouter;
  return prescreenModel.trim().length > 0 && apiKey.length > 0 && mergedPromptConfigured();
}

/** What classify calls. Null when off, failed, or nothing drops. */
export async function prescreenJob(
  url: string,
  pageText: string,
  gates: PrescreenGates,
): Promise<PrescreenDrop | null> {
  if (!prescreenConfigured()) return null;
  // Deliberately not model-health's noteModelError: this model's outage must not hold the queue.
  const result = await askPrescreen(pageText);
  if (!result) return null;
  fmt.scraperPrescreen.log({ url, ...result });
  return prescreenVerdict(result.answers, gates);
}
