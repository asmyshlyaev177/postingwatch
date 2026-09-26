/**
 * Shared scaffolding for this folder's evalite benches, each of which is a thin
 * wrapper: load a fixture, list variants, run the model, score. The repeating
 * parts — env config, fixture loading, the stderr progress logger, the boolean
 * JSON parse, the common scorers and columns — live here so the benches stay
 * small and can't drift apart.
 *
 * Model and endpoint come from env, same as production: @jobbot/core/config
 * loads the repo-root .env, and a command-line var still wins.
 */
import fs from 'node:fs';
import path from 'node:path';
import '@jobbot/core/config';
import { jsonrepair } from 'jsonrepair';
import { llmChat, type LlmProvider } from './llm-client.js';

/**
 * Each bench passes the default it was written against — `ollama` for the
 * per-gate prompts, `openrouter` for the merged one — and EVAL_PROVIDER points
 * it at the other route without an edit.
 */
export function resolveProvider(fallback: LlmProvider): LlmProvider {
  const env = process.env.EVAL_PROVIDER;
  if (env === 'ollama' || env === 'openrouter') return env;
  if (env) throw new Error(`EVAL_PROVIDER must be "ollama" or "openrouter", got "${env}"`);
  return fallback;
}

export const model = process.env.OLLAMA_MODEL ?? 'granite4.1:8b';
export const numCtx = Number(process.env.OLLAMA_NUM_CTX ?? 8192);
export const maxChars = Number(process.env.OLLAMA_MAX_PAGE_CHARS ?? 8000);
export const trialCount = Math.min(2, Math.max(1, Number(process.env.EVAL_TRIALS ?? 1)));

export function loadCases<T>(fixtureFile: string): T[] {
  return JSON.parse(
    fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures', fixtureFile), 'utf8'),
  ) as T[];
}

/**
 * `evalite run` prints only the final table, so this gives live feedback on
 * stderr and leaves stdout clean. `total` is cases × variants × trialCount.
 */
export function makeProgress(total: number): (variant: string, status: string, note: string) => void {
  let done = 0;
  return (variant, status, note) => {
    done += 1;
    const pct = String(Math.round((done / total) * 100)).padStart(3);
    process.stderr.write(
      `[${String(done).padStart(2)}/${total}] ${pct}%  ${variant.padEnd(22)} ${status.padEnd(10)} ${note.slice(0, 48)}\n`,
    );
  };
}

/** Calls the model with `prompt` over `text` and returns its raw string output. */
export async function runPrompt(
  prompt: string,
  text: string,
  opts?: { model?: string; provider?: LlmProvider },
): Promise<string> {
  return llmChat({
    provider: opts?.provider ?? resolveProvider('ollama'),
    model: opts?.model ?? model,
    numCtx,
    systemPrompt: prompt,
    userContent: `URL: test\n\n${text}`,
  });
}

/** Null when the field is missing or unparseable. */
export async function classifyBool(opts: {
  prompt: string;
  text: string;
  field: string;
  truncate?: boolean;
}): Promise<boolean | null> {
  const text = opts.truncate ? opts.text.slice(0, maxChars) : opts.text;
  const content = await runPrompt(opts.prompt, text);
  try {
    const val = (JSON.parse(jsonrepair(content)) as Record<string, unknown>)[opts.field];
    const s = String(val).toLowerCase().trim();
    if (val === true || s === 'true' || s === 'yes') return true;
    if (val === false || s === 'false' || s === 'no') return false;
    return null;
  } catch {
    return null;
  }
}

/**
 * For prompts emitting facts rather than one boolean. Null when the output
 * isn't repairable into an object.
 */
export async function classifyJson(opts: {
  prompt: string;
  text: string;
  truncate?: boolean;
  /** Override the fixture-wide model / provider (see resolveProvider). */
  model?: string;
  provider?: LlmProvider;
}): Promise<Record<string, unknown> | null> {
  const text = opts.truncate ? opts.text.slice(0, maxChars) : opts.text;
  const content = await runPrompt(opts.prompt, text, { model: opts.model, provider: opts.provider });
  try {
    const parsed: unknown = JSON.parse(jsonrepair(content));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

type BoolScore = { output: boolean | null; expected?: boolean };

/** Pure accuracy: 1 if the verdict matches the label. */
export const accuracyOf = (output: boolean | null, expected?: boolean): number =>
  output === expected ? 1 : 0;

/**
 * A miss on `costlyClass` — the class that must never be dropped — scores 0;
 * the opposite miss is half-penalised. costly=true for relevance and isremote
 * (never miss a frontend/remote role), false for eligibility and lang-req
 * (never drop a worldwide or allowed-language job).
 */
export const recallWeightOf = (
  output: boolean | null,
  expected: boolean | undefined,
  costlyClass: boolean,
): number => {
  if (output === expected) return 1;
  if (expected === costlyClass) return 0;
  return 0.5;
};

/** Per-case accuracy scorer for a boolean verdict. */
export const boolAccuracyScorer = {
  name: 'accuracy',
  scorer: ({ output, expected }: BoolScore): number => accuracyOf(output, expected),
};

/** Recall-weighted scorer (see {@link recallWeightOf}). */
export function recallWeightedScorer(costlyClass: boolean): {
  name: string;
  description: string;
  scorer: (s: BoolScore) => number;
} {
  return {
    name: 'recall-weighted',
    description: `hit=1, miss-on-${costlyClass}=0 (costly), other-miss=0.5`,
    scorer: ({ output, expected }) => recallWeightOf(output, expected, costlyClass),
  };
}

/** Columns for a boolean bench: labelled expected/verdict + the case note. */
export function boolColumns(trueLabel: string, falseLabel: string) {
  return ({
    input,
    output,
    expected,
  }: {
    input: { note: string };
    output: boolean | null;
    expected?: boolean;
  }) => [
    { label: 'expected', value: expected ? trueLabel : falseLabel },
    { label: 'verdict', value: output === null ? 'null' : output ? trueLabel : falseLabel },
    { label: 'note', value: input.note },
  ];
}
