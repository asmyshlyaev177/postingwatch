/**
 * The ONE prompt for the paid OpenRouter route, read from MERGED_PROMPT in .env
 * like every other prompt here.
 *
 * The local route keeps six gate prompts because an 8b model loses accuracy
 * asked all seven facts at once. A paid model does not, so it asks once.
 *
 * Facts only, like the per-gate prompts, so a threshold moves in the policy
 * modules without re-benchmarking a prompt.
 *
 * Placeholders are {{name}}, not ${name} — a dotenv value is a plain string, and
 * ${...} invites dotenv-expand interpolation at the wrong layer.
 *
 * Bench with `pnpm eval:merged`; it calls buildMergedPrompt() too, so it
 * measures what production sends.
 */
import { config } from './config.js';

/** In the order the prompt lists them. */
export const MERGED_FIELDS = [
  'isJob',
  'isRemote',
  'hiringScope',
  'locations',
  'area',
  'mainBackendLang',
  'mainFrontendFw',
  'cloudHeavy',
  'requiresGovEligibility',
  'requiresOtherLanguage',
  'belowMinSalary',
] as const;

export function mergedPromptConfigured(): boolean {
  return config.mergedPrompt.trim().length > 0;
}

/**
 * A well-formed but EMPTY object parses fine, then `isRemote: undefined` scores
 * as "not remote" and DROPS the job. A factless response is a failed call.
 */
export function hasMergedFacts(parsed: Record<string, unknown>): boolean {
  return MERGED_FIELDS.some((field) => parsed[field] !== undefined);
}

/**
 * MERGED_PROMPT with its thresholds filled in, interpolated the way the inline
 * per-gate prompts do it so both routes ask about the same policy.
 */
export function buildMergedPrompt(): string {
  const minMonthly = config.minMonthlySalaryUsd;
  const values: Record<string, string> = {
    langs: config.allowedLanguages.join(', ') || 'English',
    minMonthly: String(minMonthly),
    minAnnual: String(minMonthly * 12),
    minHourly: String(Math.round((minMonthly * 12) / 2080)),
  };
  return config.mergedPrompt.replace(
    /\{\{(\w+)\}\}/g,
    (whole: string, key: string) => values[key] ?? whole,
  );
}
