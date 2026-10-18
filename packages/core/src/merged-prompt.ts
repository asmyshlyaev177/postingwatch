/**
 * The ONE prompt every model gate reads, from MERGED_PROMPT; blank, no gate asks.
 *
 * Facts only, so a threshold moves in the policy modules without re-benchmarking
 * the prompt.
 *
 * Placeholders are {{name}}, not ${name}: the prompt is a plain string wherever it is
 * stored, and ${...} reads as a template to every editor and shell along the way.
 *
 * Bench with `pnpm eval:merged`; it calls buildMergedPrompt() too, so it
 * measures what production sends.
 */
import { OTHER_AREA, parseAreaLines } from './area-lines.js';
import { config } from './config.js';

/** In the order the prompt lists them. */
export const MERGED_FIELDS = [
  'isJob',
  'isRemote',
  'hiringScope',
  'locations',
  'area',
  'requiresGovEligibility',
  'requiresOtherLanguage',
  'belowMinSalary',
  'workSplit',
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

/** The applicant's AREAS as the prompt's enum, its definitions and its workSplit shape. */
function getAreaPromptValues(): Record<string, string> {
  const areas = parseAreaLines(config.areas);
  const labels = [...areas.map((a) => a.label), OTHER_AREA];
  return {
    areas: labels.join('|'),
    areaDefinitions: areas.map((a) => `${a.label} (${a.definition})`).join(' > '),
    areaShares: `{${labels.map((label) => `"${label}": <0-100>`).join(', ')}}`,
  };
}

/** MERGED_PROMPT with the applicant's thresholds and areas filled in. */
export function buildMergedPrompt(): string {
  return fillPromptPlaceholders(config.mergedPrompt);
}

/** Any prompt text with the applicant's thresholds and areas filled in; unknown names stay. */
export function fillPromptPlaceholders(text: string): string {
  const minMonthly = config.minMonthlySalaryUsd;
  const values: Record<string, string> = {
    langs: config.allowedLanguages.join(', ') || 'English',
    minMonthly: String(minMonthly),
    minAnnual: String(minMonthly * 12),
    minHourly: String(Math.round((minMonthly * 12) / 2080)),
    ...getAreaPromptValues(),
  };
  return text.replace(/\{\{(\w+)\}\}/g, (whole: string, key: string) => values[key] ?? whole);
}
