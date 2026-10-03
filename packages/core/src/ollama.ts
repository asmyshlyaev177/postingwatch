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

// Every model call is an OpenAI-compatible POST /v1/chat/completions: the local
// llm-queue by default, OpenRouter as fallback, hard-fail with neither (./CLAUDE.md).

export interface LlmConn {
  /** Base URL, or an endpoint already ending in `…/chat/completions`. */
  serviceUrl: string;
  /** '' → no auth. */
  apiKey: string;
  /** '' → the local llm-queue (owns its model) or free rotation (blank + key). */
  model: string;
  /** Send the `priority`/`numCtx` extensions and omit the `model` field. */
  isLocal: boolean;
  /** Ask all seven facts in ONE call per job instead of six. Only capable models
   *  hold accuracy that way — see src/merged-prompt.ts. */
  merged: boolean;
}

function localConn(): LlmConn {
  return { serviceUrl: config.llmqUrl, apiKey: '', model: '', isLocal: true, merged: false };
}

/** Primary route: one merged prompt per job. */
function paidConn(): LlmConn {
  return {
    serviceUrl: config.openrouter.url,
    apiKey: config.openrouter.apiKey,
    model: config.openrouter.paidModel,
    isLocal: false,
    merged: true,
  };
}

/** Free/rotating fallback, on the per-gate prompts. */
function openrouterConn(): LlmConn {
  return {
    serviceUrl: config.openrouter.url,
    apiKey: config.openrouter.apiKey,
    model: config.openrouter.model,
    isLocal: false,
    merged: false,
  };
}

export function usesMergedPrompt(): boolean {
  return activeConn?.merged === true;
}

// Null until resolveLlmConn() runs; serviceChat falls back to the local
// connection for callers that never resolve a run-wide one (match.ts, dashboard).
let activeConn: LlmConn | null = null;

/** Drop the resolved route so the next call picks one with the current key and
 *  model. A settings change is otherwise invisible to a worker mid-run. */
export function resetLlmConn(): void {
  activeConn = null;
}

// ── Free-model rotation (third-party auto path) ─────────────────────────────

// A key with a BLANK model rotates the provider's free models, advancing only
// after this many consecutive failures so a blip does not thrash the list.
const ROTATE_AFTER = 2;
let freeModels: string[] = [];
let freeModelIdx = 0;
let freeFailStreak = 0;

function resetModelRotation(): void {
  freeModels = [];
  freeModelIdx = 0;
  freeFailStreak = 0;
}

// ── Rate-limit backoff ──────────────────────────────────────────────────────

// A free 429 is ACCOUNT-WIDE, so rotating models cannot escape it. Module-global
// so parallel workers share it: a near reset is waited out, a far one fails open.
let rateLimitedUntil = 0; // epoch ms; 0 = not rate-limited
const RATE_LIMIT_MAX_WAITS = 1; // then fail open, so no worker stalls long
const MAX_LLM_ATTEMPTS = 3;

// ── Paid-route exhaustion → demote to the local llm-queue ───────────────────

// Silent exhaustion would fail every gate open and mail out unfiltered jobs, so
// the first 402 notifies the desktop and demotes. Latched against re-notifying.
const CREDIT_EXHAUSTED_RE =
  /insufficient (?:credit|balance|funds)|requires more credits|can only afford|payment required|quota exceeded|exceeded your current quota/i;
let demotedFromPaid = false;

const isCreditStatus = (status: number): boolean => status === 402;

/** OpenRouter also reports exhaustion as a 200 carrying an error message. */
const isCreditMessage = (text: string): boolean => CREDIT_EXHAUSTED_RE.test(text);

const labelOf = (conn: LlmConn): string => (conn.isLocal ? 'llm-queue service' : 'OpenRouter');

/** The paid model available to escape a free-tier cooldown. */
const paidModelOf = (conn: LlmConn): string => (conn.isLocal ? '' : config.openrouter.paidModel);

/**
 * Demote once, true when the caller should retry. The local service is pinged
 * first: demoting to a dead endpoint trades a loud failure for a silent one.
 */
async function demoteFromPaid(reason: string): Promise<boolean> {
  if (demotedFromPaid || !activeConn?.merged) return false;
  demotedFromPaid = true;
  log(`[OLLAMA] paid model ${activeConn.model} unusable: ${reason}`, 'error');
  if (!(await pingLlmService())) {
    notifyDesktop(
      'JobBot: LLM unavailable',
      `Paid OpenRouter model is out of credit (${reason}) and the local llm-queue at ` +
        `${config.llmqUrl} is down. Classification is failing open — start \`llm-queue serve\`.`,
      30_000,
    );
    log(`[OLLAMA] local llm-queue at ${config.llmqUrl} is also down — cannot demote`, 'error');
    return false;
  }
  activeConn = localConn();
  notifyDesktop(
    'JobBot: OpenRouter out of credit',
    `Switched to the local llm-queue (${config.llmqUrl}) with the per-gate prompts. ` +
      `Top up OpenRouter to restore ${config.openrouter.paidModel}.`,
    30_000,
  );
  log(`[OLLAMA] demoted to local llm-queue at ${config.llmqUrl} (per-gate prompts)`, 'warn');
  return true;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** ms until the recorded window resets; 0 when not rate-limited. */
function rateLimitRemaining(): number {
  return Math.max(0, rateLimitedUntil - Date.now());
}

/** When the window resets, read off the 429 response headers. */
function parseRateLimitReset(res: Response): number {
  const reset = res.headers.get('x-ratelimit-reset');
  if (reset && /^\d+$/.test(reset.trim())) {
    let n = Number(reset.trim());
    if (n < 1e12) n *= 1000; // epoch seconds → ms (OpenRouter sends ms)
    if (n > Date.now()) return n;
  }
  const retryAfter = res.headers.get('retry-after');
  if (retryAfter && /^\d+$/.test(retryAfter.trim())) {
    const s = Number(retryAfter.trim());
    if (s > 0) return Date.now() + s * 1000;
  }
  // Fallback: the per-minute window resets at the next minute boundary.
  return Math.ceil((Date.now() + 1) / 60_000) * 60_000;
}

/** Extends the shared cooldown. `paidModel` only shapes the log line —
 *  resolveModel reads it from config. */
function noteRateLimit(res: Response, label: string, paidModel: string): void {
  const until = parseRateLimitReset(res);
  if (until > rateLimitedUntil) {
    rateLimitedUntil = until;
    const secs = Math.round((until - Date.now()) / 1000);
    log(
      paidModel
        ? `[OLLAMA] ${label} free tier rate-limited (429) — using paid model ${paidModel} for ~${secs}s (until the window resets)`
        : `[OLLAMA] ${label} 429 rate limit — cooling down ${secs}s (until ${new Date(until).toISOString()})`,
      'warn',
    );
  }
}

/** Auto free-model rotation: a key but no explicit model. */
function usesFreeRotation(conn: LlmConn): boolean {
  return conn.model === '' && conn.apiKey !== '';
}

/**
 * `AbortSignal.timeout` throws a bare "This operation was aborted", naming
 * neither the model nor the wait. Anything not an abort passes through.
 */
function timeoutError(err: unknown, signal: AbortSignal, label: string, model: string): unknown {
  if (!signal.aborted) return err;
  const secs = Math.round(config.ollama.timeoutMs / 1000);
  return new Error(
    `${label} timed out after ${secs}s${model ? ` (model ${model})` : ''} — no response`,
    { cause: err },
  );
}

function chatCompletionsUrl(serviceUrl: string): string {
  const base = serviceUrl.replace(/\/$/, '');
  return base.endsWith('/chat/completions') ? base : `${base}/v1/chat/completions`;
}

function modelsUrl(serviceUrl: string): string {
  const base = serviceUrl.replace(/\/$/, '');
  return base.endsWith('/chat/completions')
    ? base.replace(/\/chat\/completions$/, '/models')
    : `${base}/v1/models`;
}

function buildHeaders(conn: LlmConn): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (!conn.apiKey) return headers;
  // Node's fetch quotes a header value it refuses, whole key included, in an error
  // that the logs, the run's Log and the dashboard all show.
  if (!API_KEY_PATTERN.test(conn.apiKey)) {
    throw new Error('The OpenRouter API key holds a space or a line break; enter it again.');
  }
  headers.Authorization = `Bearer ${conn.apiKey}`;
  return headers;
}

interface ProviderModel {
  id?: string;
  pricing?: { prompt?: string; completion?: string };
  supported_parameters?: string[];
  architecture?: { input_modalities?: string[]; output_modalities?: string[]; modality?: string };
}

/**
 * Text in and text out, so an audio/image generator never enters the rotation.
 * Absent modality arrays mean another provider: assume usable, don't empty the list.
 */
function isTextModel(m: ProviderModel): boolean {
  const out = m.architecture?.output_modalities;
  const inp = m.architecture?.input_modalities;
  const outputsTextOnly = !Array.isArray(out) || (out.length > 0 && out.every((x) => x === 'text'));
  const acceptsText = !Array.isArray(inp) || inp.includes('text');
  return outputsTextOnly && acceptsText;
}

async function fetchModelList(conn: LlmConn): Promise<ProviderModel[]> {
  const res = await fetch(modelsUrl(conn.serviceUrl), {
    headers: buildHeaders(conn),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`models ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { data?: ProviderModel[] };
  return data.data ?? [];
}

/**
 * Free models that also advertise `response_format`: we send JSON mode, and one
 * without it answers 400. A provider reporting no parameters skips that check.
 */
function setFreeModels(list: ProviderModel[]): void {
  const supportsJsonMode = (m: ProviderModel) =>
    !Array.isArray(m.supported_parameters) || m.supported_parameters.includes('response_format');
  freeModels = list
    .filter(
      (m) =>
        Number(m.pricing?.prompt) === 0 &&
        Number(m.pricing?.completion) === 0 &&
        supportsJsonMode(m) &&
        isTextModel(m),
    )
    .map((m) => m.id ?? '')
    .filter(Boolean);
  freeModelIdx = 0;
  freeFailStreak = 0;
}

/** Paid model during a cooldown, else the explicit model, else the current
 *  rotating free one, else '' (the local service owns its model). */
function resolveModel(conn: LlmConn): string {
  // The paid model isn't subject to the free-models-per-min cap, so a cooldown
  // continues on it instead of waiting.
  if (!conn.isLocal && config.openrouter.paidModel && rateLimitRemaining() > 0) {
    return config.openrouter.paidModel;
  }
  if (conn.model) return conn.model;
  if (!usesFreeRotation(conn)) return '';
  return freeModels.length ? freeModels[freeModelIdx % freeModels.length] : '';
}

/** Advances the rotation after ROTATE_AFTER consecutive failures. */
function noteModelResult(conn: LlmConn, ok: boolean): void {
  if (!usesFreeRotation(conn) || freeModels.length === 0) return;
  if (ok) {
    freeFailStreak = 0;
    return;
  }
  if (++freeFailStreak >= ROTATE_AFTER) {
    freeModelIdx = (freeModelIdx + 1) % freeModels.length;
    freeFailStreak = 0;
    log(`[OLLAMA] rotating to free model ${freeModels[freeModelIdx]}`, 'warn');
  }
}

/**
 * True when any LLM-backed gate is on. With all off (the structure-only E2E run)
 * the scheduler skips resolveLlmConn(), so a missing model fails nothing.
 */
export function llmInUse(): boolean {
  return Boolean(
    config.jobPrompt ||
    config.isRemotePrompt ||
    config.eligibilityPrompt ||
    config.relevancePrompt ||
    config.minMonthlySalaryUsd > 0 ||
    (config.checkLanguageRequirements && config.allowedLanguages.length > 0) ||
    (config.locationLlmFallback && config.excludedLocations.length > 0),
  );
}

/**
 * Picks and caches the run's endpoint, or THROWS rather than degrade silently.
 * The scheduler's throw fails the run; serviceChat maps it to null.
 */
export async function resolveLlmConn(): Promise<LlmConn> {
  // A fresh choice drops any stale cooldown; a still-active limit re-establishes
  // itself on the first call.
  rateLimitedUntil = 0;
  demotedFromPaid = false;

  // 1. Paid OpenRouter: one merged prompt per job, no free-tier cap. /v1/models
  //    proves reachability, so it cannot shadow a healthy local service.
  const paid = paidConn();
  if (paid.apiKey && paid.model && !mergedPromptConfigured()) {
    log(
      `[OLLAMA] OPENROUTER_PAID_MODEL=${paid.model} is set but MERGED_PROMPT is blank — ` +
        `the paid route needs it; falling through to the local llm-queue`,
      'warn',
    );
  } else if (paid.apiKey && paid.model) {
    try {
      await fetchModelList(paid);
      activeConn = paid;
      log(`[OLLAMA] using paid OpenRouter model ${paid.model} (merged prompt)`, 'debug');
      return activeConn;
    } catch (err) {
      log(
        `[OLLAMA] paid OpenRouter model ${paid.model} unreachable ` +
          `(${err instanceof Error ? err.message : String(err)}) — trying local llm-queue`,
        'warn',
      );
    }
  }

  // 2. Local llm-queue, six per-gate prompts.
  if (await pingLlmService()) {
    activeConn = localConn();
    log(`[OLLAMA] using local llm-queue at ${config.llmqUrl}`, 'debug');
    return activeConn;
  }

  // 3. Free/rotating OpenRouter, also per-gate.
  const or = openrouterConn();
  if (or.apiKey) {
    resetModelRotation();
    try {
      const list = await fetchModelList(or);
      if (!or.model) setFreeModels(list);
      if (or.model || freeModels.length > 0) {
        activeConn = or;
        const model = or.model || `auto:${resolveModel(or)}`;
        log(
          `[OLLAMA] local llm-queue at ${config.llmqUrl} down — falling back to ` +
            `OpenRouter (${or.serviceUrl}, model=${model})`,
          'warn',
        );
        return activeConn;
      }
      log(`[OLLAMA] OpenRouter fallback reachable but exposed no usable free model`, 'error');
    } catch (err) {
      log(
        `[OLLAMA] OpenRouter fallback unreachable: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    }
  }

  activeConn = null;
  throw new Error(
    `No LLM endpoint available: local llm-queue at ${config.llmqUrl} is unreachable` +
      (or.apiKey
        ? ` and the OpenRouter fallback at ${or.serviceUrl} could not be reached`
        : ` and no OPENROUTER_API_KEY is set for a fallback`) +
      '. Start `llm-queue serve` or configure OpenRouter.',
  );
}

function buildChatBody(
  conn: LlmConn,
  model: string,
  systemPrompt: string,
  userContent: string,
  priority: boolean,
): Record<string, unknown> {
  return {
    // Required by third-party servers; the local llm-queue owns its model.
    ...(model ? { model } : {}),
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    // llm-queue extensions: `numCtx` sizes its context to the high-water max,
    // `priority` jumps the scrape queue. A third-party body stays clean of them.
    ...(conn.isLocal ? { priority, numCtx: config.ollama.numCtx } : {}),
    // Every response is parsed as JSON, and SSE tokens would only be reassembled.
    response_format: { type: 'json_object' },
    stream: false,
  };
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

/** An error the provider sent in a body, as a string or as `{message}`. */
type ProviderError = { message?: string } | string;

const readProviderError = (error: ProviderError): string =>
  typeof error === 'string' ? error : (error.message ?? 'unknown error');

/** One tiny request to `model`, shaped as the classifier's are; the classifier's own state is left alone. */
export async function testModelConnection(
  model: string,
  apiKey = config.openrouter.apiKey,
): Promise<ModelTestResult> {
  if (!apiKey) return { ok: false, ms: 0, error: 'No OpenRouter API key is set.' };
  const started = Date.now();
  const error = await askTestQuestion(model, apiKey);
  const ms = Date.now() - started;
  if (error === null) return { ok: true, ms };
  return { ok: false, ms, error: error.slice(0, MAX_ERROR_CHARS) };
}

/** What went wrong with the test request, or null when the model answered. */
async function askTestQuestion(model: string, apiKey: string): Promise<string | null> {
  const conn: LlmConn = {
    serviceUrl: config.openrouter.url,
    apiKey,
    model,
    isLocal: false,
    merged: true,
  };
  const signal = AbortSignal.timeout(TEST_TIMEOUT_MS);
  try {
    const res = await fetch(chatCompletionsUrl(conn.serviceUrl), {
      method: 'POST',
      headers: buildHeaders(conn),
      body: JSON.stringify({
        ...buildChatBody(conn, model, 'Answer in JSON.', 'Reply with {"ok": true}.', false),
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

/** The provider turned the model or the key down: asking again gets the same answer. */
class ModelRefusedError extends Error {}

// An unknown model, a rejected key, a model nothing serves; any other 400 can be one posting's
// length. The free rotation moves past a model it cannot use, so only a named one is refused.
const isRefusal = (conn: LlmConn, status: number, body: string): boolean =>
  !usesFreeRotation(conn) &&
  (status === 401 || status === 404 || (status === 400 && /not a valid model/i.test(body)));

// One round-trip to the active connection, returning the raw model output.
// Throws on transport/HTTP/model error; callers map that to null unless fatal.
async function serviceChat(
  systemPrompt: string,
  userContent: string,
  priority = false,
): Promise<string> {
  // A no-op during a scrape run (the scheduler resolved already); this covers
  // callers that never went through it, like the dashboard's match phrase.
  const resolved = activeConn ?? (await resolveLlmConn());

  let waited = 0;
  for (let attempt = 1; ; attempt++) {
    // Re-read every attempt: demoteFromPaid() can swap activeConn mid-call.
    const conn = activeConn ?? resolved;
    const label = labelOf(conn);
    const paidModel = paidModelOf(conn);
    // A paid model escapes the cooldown without waiting, since resolveModel()
    // routes to it. Otherwise wait out a soon reset and fail open on a far one.
    const cooldown = rateLimitRemaining();
    if (cooldown > 0 && !paidModel) {
      if (cooldown > config.openrouter.rateLimitWaitMs || waited >= RATE_LIMIT_MAX_WAITS) {
        throw new Error(
          `${label} rate-limited ${Math.round(cooldown / 1000)}s — skipping LLM (fail-open)`,
        );
      }
      log(
        `[OLLAMA] ${label} rate-limited — waiting ${Math.round(cooldown / 1000)}s for reset`,
        'debug',
      );
      await sleep(cooldown + 250);
      waited++;
    }

    const model = resolveModel(conn);
    let res: Response;
    // One deadline for headers AND body. Node's fetch has none, so a provider
    // that connects and never answers would wedge this serially-awaited worker.
    const signal = AbortSignal.timeout(config.ollama.timeoutMs);
    try {
      res = await fetch(chatCompletionsUrl(conn.serviceUrl), {
        method: 'POST',
        headers: buildHeaders(conn),
        body: JSON.stringify(buildChatBody(conn, model, systemPrompt, userContent, priority)),
        signal,
      });
    } catch (err) {
      noteModelResult(conn, false);
      throw timeoutError(err, signal, label, model);
    }

    // Account-wide across ALL free models, so rotating is futile: record the
    // window and loop into the paid model, a wait, or fail-open.
    if (res.status === 429) {
      noteRateLimit(res, label, paidModel);
      if (attempt >= MAX_LLM_ATTEMPTS) {
        throw new Error(
          `${label} rate-limited after ${attempt} attempts — skipping LLM (fail-open)`,
        );
      }
      continue;
    }
    // Reading the body can stall on its own (headers arrive, tokens never do),
    // so it stays under the same signal.
    let data: {
      choices?: Array<{ message?: { content?: string | null; reasoning?: string | null } }>;
      error?: { message?: string } | string;
    };
    try {
      if (!res.ok) {
        const body = await res.text();
        // Out of credit: demote and retry locally rather than fail open.
        if (isCreditStatus(res.status) && (await demoteFromPaid(`HTTP ${res.status}`))) continue;
        const failure = `${label} ${res.status}: ${body}`;
        throw isRefusal(conn, res.status, body)
          ? new ModelRefusedError(failure)
          : new Error(failure);
      }
      data = (await res.json()) as typeof data;
    } catch (err) {
      noteModelResult(conn, false);
      throw timeoutError(err, signal, label, model);
    }
    if (data.error) {
      const msg = readProviderError(data.error);
      if (isCreditMessage(msg) && (await demoteFromPaid(msg))) continue;
      noteModelResult(conn, false);
      throw new Error(`${label}: ${msg}`);
    }
    noteModelResult(conn, true);
    // Some reasoning models (z-ai/glm-4.7) answer in `reasoning` and leave
    // `content` null; reading only `content` fails open on every one of them.
    const msg = data.choices?.[0]?.message;
    return msg?.content || msg?.reasoning || '';
  }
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

const FATAL_MODEL_RE = /unable to load model|model not found|no such file|pull model/i;

// Conservative for English/code mixes, and avoids needing a real tokenizer.
const CHARS_PER_TOKEN = 4;
const RESPONSE_TOKEN_BUDGET = 256;

// The service doesn't re-truncate the chat path, so payloads are capped here.
function truncate(systemPrompt: string, userContent: string): string {
  const sysTokens = Math.ceil(systemPrompt.length / CHARS_PER_TOKEN);
  const budget = config.ollama.numCtx - sysTokens - RESPONSE_TOKEN_BUDGET;
  const cap = Math.min(config.ollama.maxPageChars, Math.max(0, budget * CHARS_PER_TOKEN));
  return userContent.length > cap ? userContent.slice(0, cap) : userContent;
}

/**
 * Lets a run warn up front instead of having every classify() silently return
 * null. Returns false rather than throwing when the service is down or slow.
 */
async function pingLlmService(): Promise<boolean> {
  try {
    const res = await fetch(`${config.llmqUrl.replace(/\/$/, '')}/health`, {
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// Null on non-fatal failure (network, timeout, unparseable); throws only on
// fatal model errors.
async function classify<T extends Record<string, unknown>>(
  name: string,
  systemPrompt: string,
  url: string,
  pageText: string,
  // May return null to reject an answer that parsed but said nothing useful,
  // which fails open like a transport failure.
  build: (parsed: Record<string, unknown>) => T | null,
): Promise<T | null> {
  const userContent = truncate(systemPrompt, `URL: ${url}\n\n${pageText}`);
  log(`[OLLAMA] ${name}\n === ${name} INPUT ===\n${userContent}`, 'debug');
  try {
    const raw = await serviceChat(systemPrompt, userContent);
    log(`=== ${name} OUTPUT ===\n${raw}`, 'debug');
    const answer = build(JSON.parse(jsonrepair(raw)) as Record<string, unknown>);
    // Whichever gate asked: a posting the language gate drops was still answered.
    if (answer) noteModelAnswered();
    return answer;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (FATAL_MODEL_RE.test(msg)) throw new Error(`[OLLAMA] Fatal: ${msg}`, { cause: err });
    log(`[OLLAMA] ${name} failed (${msg})`, 'error');
    noteModelError(msg, err instanceof ModelRefusedError);
    return null;
  }
}

// ── Merged route: one call answers every gate ───────────────────────────────

// Gates keep their signatures and drop order, reading fields off the memoized
// response. The memo is per-job: outside withJobFacts() each gate re-asks.
const jobFactsStore = new AsyncLocalStorage<{ facts?: Promise<Record<string, unknown> | null> }>();

/** Scopes one job so the merged route asks exactly once for it. */
export function withJobFacts<T>(fn: () => Promise<T>): Promise<T> {
  return jobFactsStore.run({}, fn);
}

/** Null on failure; the isJob gate turns that into a retry of the whole job. */
function mergedFacts(url: string, pageText: string): Promise<Record<string, unknown> | null> {
  const ask = () =>
    classify('classifyMerged', buildMergedPrompt(), url, pageText, (facts) => {
      if (hasMergedFacts(facts)) return facts;
      log(`[OLLAMA] classifyMerged ${url} → answered no facts`, 'error');
      noteModelError('the model answered with none of the facts asked for');
      return null;
    });
  const store = jobFactsStore.getStore();
  if (!store) return ask();
  return (store.facts ??= ask());
}

/** `map` never sees null: a failed merged call is null to every gate. */
async function fromMergedFacts<T>(
  url: string,
  pageText: string,
  map: (facts: Record<string, unknown>) => T,
): Promise<T | null> {
  const facts = await mergedFacts(url, pageText);
  return facts === null ? null : map(facts);
}

export async function classifyJobPage(
  url: string,
  pageText: string,
): Promise<JobClassification | null> {
  // An absent field means the prompt didn't answer — keep the page.
  if (usesMergedPrompt()) {
    return fromMergedFacts(url, pageText, (f) => ({
      isJob: f.isJob === undefined || boolField(f, 'isJob'),
    }));
  }
  if (config.jobPrompt) {
    return classify('classifyJobPage', config.jobPrompt, url, pageText, (p) => ({
      isJob: boolField(p, 'isJob'),
    }));
  }

  return { isJob: true };
}

// Both halves of "can I take this job?": no in-person attendance, and will they
// hire here. The prompt emits facts, scoreRemote() applies the policy.
export async function classifyIsRemote(
  url: string,
  pageText: string,
): Promise<RemoteVerdict | null> {
  if (!config.isRemotePrompt) {
    return {
      isRemote: true,
      geoOk: true,
      kind: 'unspecified',
      locations: [],
      reason: 'disabled',
      modelReaches: false,
    };
  }
  if (usesMergedPrompt()) {
    return fromMergedFacts(url, pageText, (f) =>
      f.isRemote === undefined ? null : scoreRemote(f, pageText),
    );
  }
  // Handlers supply a clean JSON-LD description, so the classifier never sees
  // chrome like Dice's glued "Full TimeOn-site", which dropped remote roles.
  return classify('classifyIsRemote', config.isRemotePrompt, url, pageText, (p) => {
    // An absent isRemote is silence, not a "no".
    if (p.isRemote === undefined) {
      log(`[OLLAMA] classifyIsRemote ${url} → no isRemote in answer — failing open`, 'error');
      return null;
    }
    // Same text the model saw: an unqualified "work from anywhere" overrides a
    // country inferred from a working-hours line or the company HQ.
    const verdict = scoreRemote(p, pageText);
    log(
      `[OLLAMA] classifyIsRemote ${url} → remote=${verdict.isRemote} ${verdict.reason} ` +
        `[${verdict.locations.join(', ')}]`,
      'debug',
    );
    return verdict;
  });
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
  if (!config.eligibilityPrompt) return { requiresGovEligibility: false };
  if (usesMergedPrompt()) {
    return fromMergedFacts(url, pageText, (f) => ({
      requiresGovEligibility: boolField(f, 'requiresGovEligibility'),
    }));
  }
  return classify('classifyJobEligibility', config.eligibilityPrompt, url, pageText, (p) => ({
    requiresGovEligibility: boolField(p, 'requiresGovEligibility'),
  }));
}

// The costly error is a FALSE POSITIVE, dropping a job that listed no salary, so
// the prompt defaults hard to FALSE. Benchmarks: scripts/llm-bench/salary.eval.ts.
export async function classifyJobSalary(url: string, pageText: string): Promise<JobSalary | null> {
  const minMonthly = config.minMonthlySalaryUsd;
  if (minMonthly <= 0) return { belowMinSalary: false };
  if (usesMergedPrompt()) {
    return fromMergedFacts(url, pageText, (f) => ({
      belowMinSalary: boolField(f, 'belowMinSalary'),
    }));
  }
  // Equivalents at the threshold, so the model compares whatever cadence the
  // posting uses without doing the arithmetic. Hourly ≈ annual / 2080.
  const minAnnual = minMonthly * 12;
  const minHourly = Math.round((minMonthly * 12) / 2080);
  const systemPrompt = `You are a job-posting classifier. Decide whether the posting states compensation that is BELOW this applicant's minimum:
  • ${minMonthly} USD per MONTH
  • equivalently ${minAnnual} USD per YEAR
  • equivalently about ${minHourly} USD per HOUR

DEFAULT ANSWER IS FALSE. Only flip to TRUE when the posting states an explicit salary, pay rate, or range AND that pay is clearly below the minimum above.

How to compare:
  1. Find the stated pay. It may be per year ("$90k/year", "USD 120,000"), per month ("€2,000/mo"), per hour ("$18/hr"), per week, or per day.
  2. Normalise it to the SAME cadence as a threshold above before comparing (annual ÷ 12 = monthly; hourly × 2080 = annual). Do NOT compare an hourly number to a yearly threshold.
  3. If the pay is a RANGE, compare the TOP of the range. Keep the job (FALSE) unless even the maximum is below the minimum.
  4. Non-USD currencies: convert roughly to USD (EUR/GBP ≈ 1.1–1.3× USD; INR ≈ 0.012× USD). If you are unsure of the conversion, answer FALSE.

Return FALSE (keep the job) for ALL of these:
  ✗ No salary, pay, rate, or compensation figure anywhere in the posting → FALSE. This is the most common case — silence is NOT "below".
  ✗ Pay meets or exceeds the minimum, or the top of the range does.
  ✗ Only equity, "competitive salary", "market rate", or a benefits list with no number.
  ✗ A number that is not compensation (revenue, funding raised, team size, years of experience, "$1M ARR", "Series B", employee count).
  ✗ You cannot tell the cadence (per hour vs per year) and it changes the verdict.

Examples — TRUE (below minimum, reject):
  "Salary: $1,500 per month" → true
  "Compensation: $18,000 / year" → true (= $1,500/mo)
  "Rate: $8 per hour" → true (≈ $16,640/yr)

Examples — FALSE (keep):
  "We offer a competitive salary and equity." → false (no number)
  "This role does not list a salary." → false
  "$90,000 – $130,000 per year" → false (top well above minimum)
  "$3,000 – $6,000 / month" → false (top above minimum)
  "$40/hour" → false (≈ $83,200/yr)
  "Backed by $20M in Series B funding" → false (not compensation)

Return ONLY: {"belowMinSalary": true} or {"belowMinSalary": false}.`;
  return classify('classifyJobSalary', systemPrompt, url, pageText, (p) => ({
    belowMinSalary: boolField(p, 'belowMinSalary'),
  }));
}

export async function classifyJobLanguageReq(
  url: string,
  pageText: string,
): Promise<JobLanguageReq | null> {
  if (!config.checkLanguageRequirements || config.allowedLanguages.length === 0) {
    return { requiresOtherLanguage: false };
  }
  if (usesMergedPrompt()) {
    return fromMergedFacts(url, pageText, (f) => ({
      requiresOtherLanguage: boolField(f, 'requiresOtherLanguage'),
    }));
  }
  const langs = config.allowedLanguages.join(', ');
  // v6-nationality-trap (scripts/llm-bench/lang-req.eval.ts): 90% on the fixture,
  // 100% recall. "Ukrainian teachers" still reads as a language requirement.
  const systemPrompt = `You are a job-posting classifier. Determine whether this job posting REQUIRES the applicant to speak, write, or demonstrate proficiency in any language OTHER THAN: ${langs}.

DEFAULT ANSWER IS FALSE. Most global remote jobs require only English. Flip to TRUE only when you can quote a phrase matching ONE of these patterns:
  ✓ "<non-allowed language> required", "must speak <language>", "fluent <language>", "native <language> speaker", "<language> C1/C2/B1/B2 level"
  ✓ "<non-allowed language> AND English mandatory", "bilingual <non-allowed language>"

TRAP PHRASES — return FALSE for all of these:
  ✗ "<language> is not required" or "(X is a plus/nice-to-have)" → optional
  ✗ "<nationality> teachers/tutors/instructors" (e.g. "Ukrainian teachers", "French instructors") → staff nationality, not applicant requirement
  ✗ Company offers "<language> classes/courses" → a perk for the employee
  ✗ Company name or job title in another language
  ✗ Location / timezone (e.g. "Warsaw, Poland", "CET timezone")
  ✗ "international team", "global clients", "multilingual environment"
  ✗ EEO / diversity statements

KEY DISTINCTION — "Ukrainian teachers" means teachers who ARE Ukrainian (nationality), NOT a requirement to speak Ukrainian.

Examples — TRUE:
  "Native Polish + fluent English (C1/C2)" → true
  "Proficiency in German is a must" → true
  "C1 level in English and Polish" → true
  "Fluent French and English mandatory" → true

Examples — FALSE:
  "Free English classes with native speakers or Ukrainian teachers" → false (Ukrainian = nationality of teachers, not a language the applicant must speak)
  "French is not required" → false (negation)
  "Fluent English C1 level" → false (allowed language)

Return ONLY: {"requiresOtherLanguage": true} or {"requiresOtherLanguage": false}.`;
  return classify('classifyJobLanguageReq', systemPrompt, url, pageText, (p) => ({
    requiresOtherLanguage: boolField(p, 'requiresOtherLanguage'),
  }));
}

// v19-primary-stack emits facts and scoreRelevance() decides: no boolean, since
// the model has a hard positive prior on isRelevant (src/relevance-score.ts).
export async function classifyJobRelevance(
  url: string,
  pageText: string,
): Promise<JobRelevance | null> {
  if (!config.relevancePrompt) return { isRelevant: true };
  if (usesMergedPrompt()) {
    return fromMergedFacts(url, pageText, (f) => {
      const { isRelevant, reason } = scoreRelevance(f, pageText);
      log(`[OLLAMA] classifyJobRelevance ${url} → ${reason} (${isRelevant})`, 'debug');
      return { isRelevant };
    });
  }
  return classify('classifyJobRelevance', config.relevancePrompt, url, pageText, (p) => {
    if (p.area !== undefined || p.primaryActivity !== undefined) {
      // Backend-tilt phrases match the job text, so score the text it saw.
      const { isRelevant, reason } = scoreRelevance(p, pageText);
      log(`[OLLAMA] classifyJobRelevance ${url} → ${reason} (${isRelevant})`, 'debug');
      return { isRelevant };
    }
    return { isRelevant: boolField(p, 'isRelevant') };
  });
}
