/**
 * The ONE prompt every model gate reads, from MERGED_PROMPT; blank, no gate asks.
 *
 * Facts only, so a threshold moves in the policy modules without re-benchmarking
 * the prompt.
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

/** MERGED_PROMPT with the applicant's thresholds filled in. */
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
