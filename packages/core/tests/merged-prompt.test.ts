import { describe, it, expect, vi, beforeEach } from 'vitest';

// The merged prompt carries the applicant's thresholds. If these drift, the model
// silently filters on a different salary/language policy than the settings say.
//
// TEMPLATE is a trimmed stand-in for MERGED_PROMPT: the real one lives in .env and
// asserting its wording here would just duplicate the file. What matters is that
// the placeholders resolve and the field list stays in sync with the gates.
const TEMPLATE = `Report FACTS as JSON:
{"isJob": bool, "isRemote": bool, "hiringScope": str, "locations": [], "area": "<{{areas}}>",
 "requiresGovEligibility": bool, "requiresOtherLanguage": bool, "belowMinSalary": bool,
 "workSplit": {{areaShares}}}
FACT 4 — area, first match wins: {{areaDefinitions}}
FACT 6 — requiresOtherLanguage: a language OTHER THAN {{langs}}?
FACT 7 — belowMinSalary: below {{minMonthly}} USD per MONTH (= {{minAnnual}} USD/year = about {{minHourly}} USD/hour)?
Unknown placeholder stays put: {{nope}}`;

vi.mock('#src/config.js', () => ({
  config: {
    allowedLanguages: ['English', 'Russian'],
    minMonthlySalaryUsd: 3300,
    areas: '// the taxonomy\nFrontend: browser UI\n\nsales: closes deals, carries a quota',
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

  it('lists the configured areas, with other for what fits none, in the shape and the split', () => {
    const prompt = buildMergedPrompt();
    expect(prompt).toContain('"area": "<frontend|sales|other>"');
    expect(prompt).toContain(
      '"workSplit": {"frontend": <0-100>, "sales": <0-100>, "other": <0-100>}',
    );
  });

  it('spells each area out in the order the lines give, which is the priority', () => {
    expect(buildMergedPrompt()).toContain(
      'first match wins: frontend (browser UI) > sales (closes deals, carries a quota)',
    );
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
