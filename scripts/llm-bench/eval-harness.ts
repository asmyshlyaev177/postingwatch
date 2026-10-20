/**
 * What every evalite bench here repeats — env config, fixtures, the stderr progress
 * logger, the JSON parse — kept in one place so the benches can't drift apart.
 *
 * The model comes from settings.jsonc, as in production: @postingwatch/core/config reads it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '@postingwatch/core/config';
import { modelUserContent } from '@postingwatch/core/llm';
import { jsonrepair } from 'jsonrepair';
import { llmChat } from './llm-client.js';

/** EVAL_MODEL, else the model production asks. */
export const model = process.env.EVAL_MODEL ?? config.openrouter.paidModel;
export const maxChars = config.llm.maxPageChars;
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
      `[${String(done).padStart(2)}/${total}] ${pct}%  ${variant.padEnd(22)} ${status.padEnd(26)} ${note.slice(0, 110)}\n`,
    );
  };
}

/** Calls the model with `prompt` over `text` and returns its raw string output. */
export async function runPrompt(
  prompt: string,
  text: string,
  opts?: { model?: string },
): Promise<string> {
  return llmChat({
    model: opts?.model ?? model,
    systemPrompt: prompt,
    userContent: modelUserContent(text),
  });
}

/**
 * For prompts emitting facts rather than one boolean. Null when the output
 * isn't repairable into an object.
 */
export async function classifyJson(opts: {
  prompt: string;
  text: string;
  truncate?: boolean;
  /** Override the fixture-wide model. */
  model?: string;
}): Promise<Record<string, unknown> | null> {
  const text = opts.truncate ? opts.text.slice(0, maxChars) : opts.text;
  const content = await runPrompt(opts.prompt, text, { model: opts.model });
  try {
    const parsed: unknown = JSON.parse(jsonrepair(content));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
