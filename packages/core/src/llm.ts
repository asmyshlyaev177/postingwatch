import { AsyncLocalStorage } from 'node:async_hooks';
import { jsonrepair } from 'jsonrepair';
import { config } from './config.js';
import { log } from './debug.js';
import { notifyDesktop } from './notifier.js';
import { buildMergedPrompt, hasMergedFacts, mergedPromptConfigured } from './merged-prompt.js';
import { MAX_ERROR_CHARS, noteModelAnswered, noteModelError } from './model-health.js';
import { scoreRelevance } from './relevance-score.js';
import { scoreRemote, type RemoteVerdict } from './remote-scope.js';
import { API_KEY_PATTERN } from './settings-schema.js';

// Every model call is an OpenAI-compatible POST /v1/chat/completions to OPENROUTER_URL, and one
// MERGED_PROMPT call per job answers every gate (./CLAUDE.md).

export interface LlmConn {
  /** Base URL, or an endpoint already ending in `…/chat/completions`. */
  url: string;
  apiKey: string;
  model: string;
}

/** The provider turned the model or the key down: asking again gets the same answer. */
export class ModelRefusedError extends Error {}
/** The refusal a top-up lifts, unlike an unknown model or a rejected key. */
export class CreditExhaustedError extends ModelRefusedError {}

/**
 * True when a gate asks the model. With none on (the structure-only e2e run) the
 * worker never checks for a model, so a blank key fails nothing.
 */
export function llmInUse(): boolean {
  return (
    mergedPromptConfigured() || (config.locationLlmFallback && config.excludedLocations.length > 0)
  );
}

/** The configured model. Throws rather than let every gate fail open on a half-set config. */
export function getLlmConn(): LlmConn {
  const { url, apiKey, paidModel } = config.openrouter;
  if (!apiKey || !paidModel) {
    const missing = apiKey ? 'OPENROUTER_PAID_MODEL' : 'OPENROUTER_API_KEY';
    throw new ModelRefusedError(`No model to ask: ${missing} is not set (Settings → Classifier).`);
  }
  return { url, apiKey, model: paidModel };
}

// Exhaustion arrives as a 402 or as any body naming it: OpenRouter sends some as a 200,
// OpenAI's quota error is a 429.
const CREDIT_EXHAUSTED_RE =
  /insufficient (?:credit|balance|funds)|requires more credits|can only afford|payment required|quota exceeded|exceeded your current quota/i;

// Every call fails until a top-up, so the desktop hears it once, and again only after an answer.
let isCreditAlertShown = false;

function alertCreditExhausted(failure: string): void {
  if (isCreditAlertShown) return;
  isCreditAlertShown = true;
  log(`[LLM] model ${config.openrouter.paidModel} is out of credit: ${failure}`, 'error');
  notifyDesktop(
    'PostingWatch: model out of credit',
    `${config.openrouter.paidModel} answered no for lack of credit. Postings wait in the queue ` +
      'until you top up and start a fetch run.',
    30_000,
  );
}

/** Names the provider in the errors the dashboard shows, OpenRouter or any compatible API. */
function labelOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * `AbortSignal.timeout` throws a bare "This operation was aborted", naming
 * neither the model nor the wait. Anything not an abort passes through.
 */
function timeoutError(
  err: unknown,
  signal: AbortSignal,
  label: string,
  { model, timeoutMs }: { model: string; timeoutMs: number },
): unknown {
  if (!signal.aborted) return err;
  const secs = Math.round(timeoutMs / 1000);
  return new Error(`${label} timed out after ${secs}s (model ${model}) — no response`, {
    cause: err,
  });
}

function chatCompletionsUrl(url: string): string {
  const base = url.replace(/\/$/, '');
  return base.endsWith('/chat/completions') ? base : `${base}/v1/chat/completions`;
}

function buildHeaders(apiKey: string): Record<string, string> {
  // Node's fetch quotes a header value it refuses, whole key included, in an error
  // that the logs, the run's Log and the dashboard all show.
  if (!API_KEY_PATTERN.test(apiKey)) {
    throw new Error('The OpenRouter API key holds a space or a line break; enter it again.');
  }
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` };
}

function buildChatBody(
  model: string,
  systemPrompt: string,
  userContent: string,
): Record<string, unknown> {
  return {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    // Every response is parsed as JSON, and SSE tokens would only be reassembled.
    response_format: { type: 'json_object' },
    stream: false,
  };
}

/** An error the provider sent in a body, as a string or as `{message}`. */
type ProviderError = { message?: string } | string;

const readProviderError = (error: ProviderError): string =>
  typeof error === 'string' ? error : (error.message ?? 'unknown error');

/**
 * The provider's "no" as an error: a refusal when asking again gets the same answer
 * (no credit, an unknown model, a rejected key). Any other 400 can be one posting's length.
 */
function providerError(
  status: number,
  message: string,
  failure: string,
  { isMainModel }: { isMainModel: boolean },
): Error {
  const isOutOfCredit = status === 402 || CREDIT_EXHAUSTED_RE.test(message);
  // The alert says postings wait in the queue, which only the main model's credit decides.
  if (isOutOfCredit && isMainModel) alertCreditExhausted(failure);
  const isRefused =
    isOutOfCredit ||
    status === 401 ||
    status === 404 ||
    (status === 400 && /not a valid model/i.test(message));
  if (isOutOfCredit) return new CreditExhaustedError(failure);
  return isRefused ? new ModelRefusedError(failure) : new Error(failure);
}

/** What the Settings button learns from one tiny request. */
export interface ModelTestResult {
  ok: boolean;
  ms: number;
  error?: string;
}

// Room for a short JSON answer and nothing more, so a press costs a fraction of a cent.
const TEST_MAX_TOKENS = 16;
// Past a typical answer (15 s at p50 on 2026-09-28), well short of the classifier's 120 s.
const TEST_TIMEOUT_MS = 30_000;

/** One tiny request to `model`, shaped as the classifier's are; the classifier's own state is left alone. */
export async function testModelConnection(
  model: string,
  apiKey = config.openrouter.apiKey,
): Promise<ModelTestResult> {
  if (!apiKey) return { ok: false, ms: 0, error: 'No OpenRouter API key is set.' };
  const started = Date.now();
  const error = await askTestQuestion({ url: config.openrouter.url, apiKey, model });
  const ms = Date.now() - started;
  if (error === null) return { ok: true, ms };
  return { ok: false, ms, error: error.slice(0, MAX_ERROR_CHARS) };
}

/** What went wrong with the test request, or null when the model answered. */
async function askTestQuestion(conn: LlmConn): Promise<string | null> {
  const signal = AbortSignal.timeout(TEST_TIMEOUT_MS);
  try {
    const res = await fetch(chatCompletionsUrl(conn.url), {
      method: 'POST',
      headers: buildHeaders(conn.apiKey),
      body: JSON.stringify({
        ...buildChatBody(conn.model, 'Answer in JSON.', 'Reply with {"ok": true}.'),
        max_tokens: TEST_MAX_TOKENS,
      }),
      signal,
    });
    if (!res.ok) return `${res.status}: ${await res.text()}`;
    // OpenRouter reports some failures, running out of credit among them, as a 200.
    const data = (await res.json()) as { error?: ProviderError };
    return data.error ? readProviderError(data.error) : null;
  } catch (err) {
    if (signal.aborted) return `no answer in ${TEST_TIMEOUT_MS / 1000} s`;
    return err instanceof Error ? err.message : String(err);
  }
}

/** A capped answer that ran out: the caller may ask again with more room. */
export class AnswerCutError extends Error {}

interface ChatCompletion {
  choices?: Array<{
    message?: { content?: string | null; reasoning?: string | null };
    finish_reason?: string | null;
  }>;
  /** OpenRouter's charge for the call, in dollars; other providers send none. */
  usage?: { cost?: number };
  error?: ProviderError;
}

/** A model's raw output and what the provider charged for it, 0 when it says nothing. */
export interface ModelAnswer {
  content: string;
  cost: number;
}

interface AskOptions {
  maxTokens?: number;
  /** Another model on the same provider connection; the configured one when absent. */
  model?: string;
  /** The configured LLM_TIMEOUT_MS when absent. */
  timeoutMs?: number;
}

/** The raw model output, for one-off asks (the setup wizard's draft) that must not count toward an outage. */
export async function askModel(
  systemPrompt: string,
  userContent: string,
  options: AskOptions = {},
): Promise<string> {
  return (await askModelAnswer(systemPrompt, userContent, options)).content;
}

// One round-trip, with the provider's charge. Throws on any failure, a 429 included:
// the worker retries an unanswered job after LLM_RETRY_MS, so nothing retries here.
export async function askModelAnswer(
  systemPrompt: string,
  userContent: string,
  options: AskOptions = {},
): Promise<ModelAnswer> {
  const base = getLlmConn();
  const conn = { ...base, model: options.model ?? base.model };
  const isMainModel = options.model === undefined;
  const label = labelOf(conn.url);
  const timeoutMs = options.timeoutMs ?? config.llm.timeoutMs;
  // One deadline for headers AND body. Node's fetch has none, so a provider
  // that connects and never answers would wedge this serially-awaited worker.
  const signal = AbortSignal.timeout(timeoutMs);
  let data: ChatCompletion;
  try {
    const res = await fetch(chatCompletionsUrl(conn.url), {
      method: 'POST',
      headers: buildHeaders(conn.apiKey),
      body: JSON.stringify({
        ...buildChatBody(conn.model, systemPrompt, userContent),
        ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
      }),
      signal,
    });
    if (!res.ok) {
      const body = await res.text();
      throw providerError(res.status, body, `${label} ${res.status}: ${body}`, { isMainModel });
    }
    // Reading the body can stall on its own (headers arrive, tokens never do),
    // so it stays under the same signal.
    data = (await res.json()) as ChatCompletion;
  } catch (err) {
    throw timeoutError(err, signal, label, { model: conn.model, timeoutMs });
  }
  if (data.error) {
    const message = readProviderError(data.error);
    throw providerError(200, message, `${label}: ${message}`, { isMainModel });
  }
  // Only the main model's answer shows its credit is back.
  if (isMainModel) isCreditAlertShown = false;
  const choice = data.choices?.[0];
  // A capped answer that ran out is cut mid-object: parsed, it would read as the fields
  // it reached, every later one defaulted. Only a capped call can tell.
  if (options.maxTokens && choice?.finish_reason === 'length') {
    throw new AnswerCutError(
      `${conn.model} ran past ${options.maxTokens} tokens before finishing its answer.`,
    );
  }
  // Some reasoning models (z-ai/glm-4.7) answer in `reasoning` and leave
  // `content` null; reading only `content` fails open on every one of them.
  const msg = choice?.message;
  return { content: msg?.content || msg?.reasoning || '', cost: data.usage?.cost ?? 0 };
}

function boolField(parsed: Record<string, unknown>, key: string): boolean {
  return parsed[key] === true || String(parsed[key]).toLowerCase() === 'true';
}

export interface JobClassification {
  isJob: boolean;
}

export interface JobRelevance {
  isRelevant: boolean;
}

export interface JobEligibility {
  requiresGovEligibility: boolean;
}

export interface JobLanguageReq {
  requiresOtherLanguage: boolean;
}

export interface JobSalary {
  belowMinSalary: boolean;
}

export interface LocationCountry {
  /** ISO-3166-1 alpha-2 code, or null when undeterminable. */
  countryCode: string | null;
}

/**
 * The user message every classifier call sends, cut to what the model is given. No URL: on
 * 2026-10-20 its country codes and slugs (jobleads /at/, "-india-") read as where to live.
 */
export function modelUserContent(pageText: string): string {
  return pageText.slice(0, config.llm.maxPageChars);
}

// Null on any failure (network, timeout, provider error, unparseable answer).
async function classify<T extends Record<string, unknown>>(
  name: string,
  systemPrompt: string,
  url: string,
  pageText: string,
  // May return null to reject an answer that parsed but said nothing useful,
  // which fails open like a transport failure.
  build: (parsed: Record<string, unknown>) => T | null,
): Promise<T | null> {
  const userContent = modelUserContent(pageText);
  log(`[LLM] ${name} ${url}\n === ${name} INPUT ===\n${userContent}`, 'debug');
  try {
    const raw = await askModel(systemPrompt, userContent);
    log(`=== ${name} OUTPUT ===\n${raw}`, 'debug');
    const answer = build(JSON.parse(jsonrepair(raw)) as Record<string, unknown>);
    // Whichever gate asked: a posting the language gate drops was still answered.
    if (answer) noteModelAnswered();
    return answer;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log(`[LLM] ${name} failed (${msg})`, 'error');
    noteModelError(msg, err instanceof ModelRefusedError);
    return null;
  }
}

// ── One call answers every gate ─────────────────────────────────────────────

// Gates keep their signatures and drop order, reading fields off the memoized
// response. The memo is per-job: outside withJobFacts() each gate re-asks.
const jobFactsStore = new AsyncLocalStorage<{ facts?: Promise<Record<string, unknown> | null> }>();

/** Scopes one job so the merged prompt is asked exactly once for it. */
export function withJobFacts<T>(fn: () => Promise<T>): Promise<T> {
  return jobFactsStore.run({}, fn);
}

/** Null on failure; the isJob gate turns that into a retry of the whole job. */
function mergedFacts(url: string, pageText: string): Promise<Record<string, unknown> | null> {
  const ask = () =>
    classify('classifyMerged', buildMergedPrompt(), url, pageText, (facts) => {
      if (hasMergedFacts(facts)) return facts;
      log(`[LLM] classifyMerged ${url} → answered no facts`, 'error');
      noteModelError('the model answered with none of the facts asked for');
      return null;
    });
  const store = jobFactsStore.getStore();
  if (!store) return ask();
  return (store.facts ??= ask());
}

/**
 * A gate's answer read off the job's facts. A blank MERGED_PROMPT turns every gate
 * off, answering `off` with no call; `map` never sees null, a failed call is null to every gate.
 */
async function fromMergedFacts<T>(
  url: string,
  pageText: string,
  off: T,
  map: (facts: Record<string, unknown>) => T | null,
): Promise<T | null> {
  if (!mergedPromptConfigured()) return off;
  const facts = await mergedFacts(url, pageText);
  return facts === null ? null : map(facts);
}

export async function classifyJobPage(
  url: string,
  pageText: string,
): Promise<JobClassification | null> {
  // An absent field means the prompt didn't answer — keep the page.
  return fromMergedFacts(url, pageText, { isJob: true }, (f) => ({
    isJob: f.isJob === undefined || boolField(f, 'isJob'),
  }));
}

const REMOTE_GATE_OFF: RemoteVerdict = {
  isRemote: true,
  geoOk: true,
  kind: 'unspecified',
  locations: [],
  reason: 'disabled',
};

// Both halves of "can I take this job?": no in-person attendance, and will they
// hire here. The prompt emits facts, scoreRemote() applies the policy.
export async function classifyIsRemote(
  url: string,
  pageText: string,
): Promise<RemoteVerdict | null> {
  // An absent isRemote is silence, not a "no".
  return fromMergedFacts(url, pageText, REMOTE_GATE_OFF, (f) =>
    f.isRemote === undefined ? null : scoreRemote(f),
  );
}

// Fallback for when the offline gazetteer can't pin a country and
// EXCLUDED_LOCATIONS targets countries.
const LOCATION_COUNTRY_PROMPT = `You map a job's location text to a country.
Return the ISO 3166-1 alpha-2 country code (two uppercase letters) of the country the location is in.
If the text names only a region, state, province, or city, return the country that contains it.
If it is fully remote with no country, or you cannot tell, return null.

Respond ONLY with JSON: {"countryCode":"XX"} or {"countryCode":null}.

Examples:
  "Hinjawadi, Pune, Mahārāshtra, IND" -> {"countryCode":"IN"}
  "Bengaluru, KA" -> {"countryCode":"IN"}
  "Kraków, Lesser Poland" -> {"countryCode":"PL"}
  "Remote - US" -> {"countryCode":"US"}
  "Fully remote" -> {"countryCode":null}`;

export async function classifyLocationCountry(
  url: string,
  location: string,
): Promise<LocationCountry | null> {
  return classify('classifyLocationCountry', LOCATION_COUNTRY_PROMPT, url, location, (p) => {
    const raw = String(p.countryCode ?? '')
      .trim()
      .toUpperCase();
    return { countryCode: /^[A-Z]{2}$/.test(raw) ? raw : null };
  });
}

export async function classifyJobEligibility(
  url: string,
  pageText: string,
): Promise<JobEligibility | null> {
  return fromMergedFacts(url, pageText, { requiresGovEligibility: false }, (f) => ({
    requiresGovEligibility: boolField(f, 'requiresGovEligibility'),
  }));
}

// The costly error is a FALSE POSITIVE, dropping a job that listed no salary, so
// MERGED_PROMPT's salary fact defaults hard to false.
export async function classifyJobSalary(url: string, pageText: string): Promise<JobSalary | null> {
  const off = { belowMinSalary: false };
  if (config.minMonthlySalaryUsd <= 0) return off;
  return fromMergedFacts(url, pageText, off, (f) => ({
    belowMinSalary: boolField(f, 'belowMinSalary'),
  }));
}

export async function classifyJobLanguageReq(
  url: string,
  pageText: string,
): Promise<JobLanguageReq | null> {
  const off = { requiresOtherLanguage: false };
  if (!config.checkLanguageRequirements || config.allowedLanguages.length === 0) return off;
  return fromMergedFacts(url, pageText, off, (f) => ({
    requiresOtherLanguage: boolField(f, 'requiresOtherLanguage'),
  }));
}

// The prompt sorts the role into the applicant's areas and scoreRelevance() decides
// (src/relevance-score.ts), so the policy moves without re-benching the prompt.
export async function classifyJobRelevance(
  url: string,
  pageText: string,
): Promise<JobRelevance | null> {
  return fromMergedFacts(url, pageText, { isRelevant: true }, (f) => {
    const { isRelevant, reason } = scoreRelevance(f);
    log(`[LLM] classifyJobRelevance ${url} → ${reason} (${isRelevant})`, 'debug');
    return { isRelevant };
  });
}
