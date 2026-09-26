import { describe, it, expect, vi, beforeEach } from 'vitest';

// The merged prompt interpolates the same thresholds the per-gate prompts do, so
// both routes ask about the same numbers. If these drift, the paid route silently
// filters on a different salary/language policy than the local one.
//
// TEMPLATE is a trimmed stand-in for MERGED_PROMPT: the real one lives in .env and
// asserting its wording here would just duplicate the file. What matters is that
// the placeholders resolve and the field list stays in sync with the gates.
const TEMPLATE = `Report FACTS as JSON:
{"isJob": bool, "isRemote": bool, "hiringScope": str, "locations": [], "area": str,
 "mainBackendLang": str, "mainFrontendFw": str, "cloudHeavy": bool,
 "requiresGovEligibility": bool, "requiresOtherLanguage": bool, "belowMinSalary": bool}
FACT 6 — requiresOtherLanguage: a language OTHER THAN {{langs}}?
FACT 7 — belowMinSalary: below {{minMonthly}} USD per MONTH (= {{minAnnual}} USD/year = about {{minHourly}} USD/hour)?
Unknown placeholder stays put: {{nope}}`;

vi.mock('#src/config.js', () => ({
  config: {
    allowedLanguages: ['English', 'Russian'],
    minMonthlySalaryUsd: 3300,
    get mergedPrompt() {
      return template;
    },
  },
}));

let template = TEMPLATE;
const { buildMergedPrompt, mergedPromptConfigured, MERGED_FIELDS } =
  await import('#src/merged-prompt.js');

describe('buildMergedPrompt', () => {
  beforeEach(() => {
    template = TEMPLATE;
  });

  it('asks for every field the gates read', () => {
    const prompt = buildMergedPrompt();
    for (const field of MERGED_FIELDS) {
      expect(prompt).toContain(`"${field}"`);
    }
  });

  it('interpolates the allowed languages', () => {
    expect(buildMergedPrompt()).toContain('OTHER THAN English, Russian?');
  });

  it('interpolates the salary threshold at all three cadences', () => {
    const prompt = buildMergedPrompt();
    expect(prompt).toContain('3300 USD per MONTH');
    expect(prompt).toContain('39600 USD/year'); // 3300 x 12
    expect(prompt).toContain('19 USD/hour'); // 39600 / 2080, rounded
  });

  // A typo'd placeholder must survive verbatim rather than becoming "undefined"
  // and silently rewriting the policy the model is asked about.
  it('leaves an unknown placeholder untouched', () => {
    expect(buildMergedPrompt()).toContain('{{nope}}');
  });

  it('reports whether MERGED_PROMPT is configured', () => {
    expect(mergedPromptConfigured()).toBe(true);
    template = '   ';
    expect(mergedPromptConfigured()).toBe(false);
    expect(buildMergedPrompt()).toBe('   ');
  });
});
