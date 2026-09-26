/**
 * SALARY prompt variants. Reject a job ONLY when it states pay clearly below
 * the minimum monthly USD, and never drop one that lists no salary at all;
 * expected=true means below minimum.
 *
 *   pnpm exec evalite run salary               # just this bench
 *   MIN_MONTHLY_SALARY_USD=3500 pnpm eval:run  # set the threshold
 *
 * Answers {"belowMinSalary": bool}. The ACTIVE variant mirrors
 * classifyJobSalary in src/ollama.ts.
 *
 * `no-salary-kept` is the hard requirement: any hasSalary=false case flagged
 * below-minimum scores 0, so a regression is obvious.
 */
import { evalite } from 'evalite';
import {
  loadCases,
  makeProgress,
  classifyBool,
  trialCount,
  boolAccuracyScorer,
  recallWeightedScorer,
} from './eval-harness.js';

interface Case {
  body: string;
  expected: boolean;
  hasSalary: boolean;
  note: string;
}

const cases = loadCases<Case>('salary-cases.json');

// Threshold injected into the prompts (mirrors config.minMonthlySalaryUsd).
const MIN_MONTHLY = Number(process.env.MIN_MONTHLY_SALARY_USD ?? 3500);
const MIN_ANNUAL = MIN_MONTHLY * 12;
const MIN_HOURLY = Math.round((MIN_MONTHLY * 12) / 2080);

// ACTIVE = v1-normalise-default-false (kept in sync with src/ollama.ts).
const PROMPTS: Record<string, string> = {
  // ACTIVE — hard default-FALSE, normalise to a common cadence, compare the TOP
  // of a range, and treat "no number" as keep. Optimised so silence and non-comp
  // numbers (funding, years, team size) never trip a rejection.
  'v1-normalise-default-false': `You are a job-posting classifier. Decide whether the posting states compensation that is BELOW this applicant's minimum:
  • ${MIN_MONTHLY} USD per MONTH
  • equivalently ${MIN_ANNUAL} USD per YEAR
  • equivalently about ${MIN_HOURLY} USD per HOUR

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

Return ONLY: {"belowMinSalary": true} or {"belowMinSalary": false}.`,
};

type Variant = { name: string; prompt: string };
const variants = Object.entries(PROMPTS).map(([name, prompt]) => ({ name, input: { name, prompt } }));
const progress = makeProgress(cases.length * variants.length * trialCount);

const TRUE_LABEL = 'below';
const FALSE_LABEL = 'ok';

type SalaryInput = { body: string; hasSalary: boolean; note: string };

/**
 * Hard invariant: a posting with NO salary info must never be rejected. Scores 0
 * for any hasSalary=false case the model flags as below-minimum; 1 otherwise.
 */
const noSalaryKeptScorer = {
  name: 'no-salary-kept',
  description: 'hasSalary=false case rejected → 0 (must never happen), else 1',
  scorer: ({ input, output }: { input: SalaryInput; output: boolean | null }): number =>
    !input.hasSalary && output === true ? 0 : 1,
};

evalite.each<Variant>(variants)('salary', {
  trialCount,
  data: async () =>
    cases.map((c) => ({
      input: { body: c.body, hasSalary: c.hasSalary, note: c.note },
      expected: c.expected,
    })),

  task: async (input, variant): Promise<boolean | null> => {
    const verdict = await classifyBool({
      prompt: variant.prompt,
      text: input.body,
      field: 'belowMinSalary',
      truncate: true,
    });
    progress(variant.name, verdict === null ? 'null' : verdict ? TRUE_LABEL : FALSE_LABEL, input.note);
    return verdict;
  },

  // costlyClass=false: never drop a keep-worthy job (no-salary or above-minimum).
  scorers: [boolAccuracyScorer, recallWeightedScorer(false), noSalaryKeptScorer],
  columns: ({ input, output, expected }) => [
    { label: 'expected', value: expected ? TRUE_LABEL : FALSE_LABEL },
    { label: 'verdict', value: output === null ? 'null' : output ? TRUE_LABEL : FALSE_LABEL },
    { label: 'hasSalary', value: input.hasSalary ? 'yes' : 'no' },
    { label: 'note', value: input.note },
  ],
});
