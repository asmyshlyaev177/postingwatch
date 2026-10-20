/**
 * The MERGED prompt — the single call answering every gate (src/merged-prompt.ts).
 *
 * The prompt under test comes from buildMergedPrompt(), so it is exactly what
 * production sends and editing MERGED_PROMPT needs no code change.
 *
 *   pnpm eval:merged                                 # production's model
 *   EVAL_MODELS=a,b,c pnpm eval:merged               # head-to-head, one table
 *   EVAL_FIXTURES=merged-form-cases.json pnpm eval:merged   # one fixture file
 *
 * OpenRouter needs OPENROUTER_API_KEY.
 */
import { evalite } from 'evalite';
import { loadCases, makeProgress, classifyJson, model, trialCount } from './eval-harness.js';
import { buildMergedPrompt, hasMergedFacts } from '@postingwatch/core/merged-prompt';
import type { ApplyQuestion } from '@postingwatch/core/apply-questions';
import { config } from '@postingwatch/core/config';
import { postingModelText, type ListingFields } from '@postingwatch/core/posting-input';
import { scoreRemote } from '@postingwatch/core/remote-scope';
import { scoreRelevance } from '@postingwatch/core/relevance-score';

/** Only the fields a case actually labels are graded. */
type Field =
  | 'isJob'
  | 'isRemote'
  | 'geoOk'
  | 'isRelevant'
  | 'requiresGovEligibility'
  | 'requiresOtherLanguage'
  | 'belowMinSalary';

interface Case {
  name: string;
  url: string;
  body: string;
  /** The posting's apply form; production puts it ahead of the body the same way. */
  applyQuestions?: ApplyQuestion[];
  /** The board's fields beside the posting; production gives them to the model. */
  listing?: ListingFields;
  expected: Partial<Record<Field, boolean>>;
  note?: string;
}

// The applicant's ALLOWED_LOCATIONS / threshold, pinned so the bench score doesn't
// move when settings.jsonc does (same as isremote.eval.ts).
const ALLOWED = ['georgia', 'tbilisi'];
const MIN_LOCATIONS = 3;
// The relevance policy production applies, like the AREAS that reach the prompt. The
// merged-review cases (2026-10-20) were labelled under it; Topaz Atlas sits at 50, under 55.
const RELEVANCE = {
  relevantAreas: config.relevantAreas,
  minRelevantShare: config.minRelevantShare,
};

// Comma-separated models give a head-to-head in one table; EVAL_MODEL stays valid for one.
const MODELS = (process.env.EVAL_MODELS ?? model)
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);

// The form cases are their own file: each carries the apply form that decides its geo label.
const FIXTURES = (
  process.env.EVAL_FIXTURES ?? 'merged-cases.json,merged-form-cases.json,merged-review-cases.json'
)
  .split(',')
  .map((f) => f.trim())
  .filter(Boolean);
const cases = FIXTURES.flatMap((file) => loadCases<Case>(file));
const variants = MODELS.map((model) => ({ name: model, input: { name: model, model } }));
const progress = makeProgress(cases.length * variants.length * trialCount);

type Verdict = { got: Partial<Record<Field, boolean>>; parsed: boolean };
type Expected = Partial<Record<Field, boolean>>;

/** The fields this case labels, paired with their expected value. */
const labelledOf = (expected: Expected = {}): [Field, boolean][] =>
  Object.entries(expected) as [Field, boolean][];

/** The labelled fields this case got wrong; every field when unparseable. */
function missesOf(output: Verdict, expected: Expected = {}): Field[] {
  const labelled = labelledOf(expected);
  if (!output.parsed) return labelled.map(([field]) => field);
  return labelled.filter(([field, want]) => output.got[field] !== want).map(([field]) => field);
}

/** Fraction of a case's labelled fields the model got right (1 when none). */
function fieldScore(output: Verdict, expected: Expected = {}): number {
  const total = labelledOf(expected).length;
  if (total === 0) return 1;
  return (total - missesOf(output, expected).length) / total;
}

/**
 * 1 for a hit, 0 for the costly direction, 0.5 for the merely annoying one. A
 * case not labelling `field` scores 1, so it neither helps nor hurts.
 */
function weighted(output: Verdict, expected: Expected = {}, field: Field, costly: boolean): number {
  const want = expected[field];
  if (want === undefined) return 1;
  if (!output.parsed) return 0;
  if (output.got[field] === want) return 1;
  return want === costly ? 0 : 0.5;
}

evalite.each<{ name: string; model: string }>(variants)('merged', {
  trialCount,
  data: async () =>
    cases.map((c) => ({
      input: {
        body: postingModelText(c.body, c.listing ?? {}, c.applyQuestions),
        url: c.url,
        note: c.note ?? c.name,
        // Echoed into the progress line only, so a miss names its case and field.
        expected: c.expected,
      },
      expected: c.expected satisfies Expected,
    })),

  task: async (input, variant): Promise<Verdict> => {
    const parsed = await classifyJson({
      prompt: buildMergedPrompt(),
      text: input.body,
      truncate: true,
      model: variant.model,
    });
    // A well-formed but EMPTY object is a non-answer, not a set of false verdicts
    // — grading it as such would credit the model for fields it never emitted.
    if (!parsed || !hasMergedFacts(parsed)) {
      progress(variant.name, 'null', input.note);
      return { got: {}, parsed: false };
    }
    const remote = scoreRemote(parsed, ALLOWED, MIN_LOCATIONS);
    const rel = scoreRelevance(parsed, RELEVANCE);
    const got: Record<Field, boolean> = {
      isJob: parsed.isJob === true,
      isRemote: remote.isRemote,
      geoOk: remote.geoOk,
      isRelevant: rel.isRelevant,
      requiresGovEligibility: parsed.requiresGovEligibility === true,
      requiresOtherLanguage: parsed.requiresOtherLanguage === true,
      belowMinSalary: parsed.belowMinSalary === true,
    };
    const misses = missesOf({ got, parsed: true }, input.expected);
    progress(
      variant.name,
      misses.length ? `MISS ${misses.join(',')}` : 'ok',
      `${input.note} [${parsed.area ?? ''}; ${remote.locations.join(', ')}]`,
    );
    return { got, parsed: true };
  },

  scorers: [
    {
      name: 'fields',
      description: 'fraction of this case’s labelled fields answered correctly',
      scorer: ({ output, expected }: { output: Verdict; expected?: Expected }) =>
        fieldScore(output, expected),
    },
    {
      // Same weighting as isremote.eval.ts: dropping a genuinely remote role is
      // the expensive error, over-filtering is merely annoying.
      name: 'remote-recall-weighted',
      description: 'hit=1, missed a REMOTE role=0 (costly), called remote when onsite=0.5',
      scorer: ({ output, expected }: { output: Verdict; expected?: Expected }) =>
        weighted(output, expected, 'isRemote', true),
    },
    {
      name: 'geo-precision-weighted',
      description: 'hit=1, let a country-locked role through=0 (costly), over-filtered=0.5',
      scorer: ({ output, expected }: { output: Verdict; expected?: Expected }) =>
        weighted(output, expected, 'geoOk', false),
    },
  ],

  columns: ({
    input,
    output,
    expected,
  }: {
    input: { note: string };
    output: Verdict;
    expected?: Expected;
  }) => {
    const total = labelledOf(expected).length;
    const misses = missesOf(output, expected);
    const detail = output.parsed
      ? misses.map((f) => `${f}!=${expected?.[f]}`).join(', ')
      : 'unparseable';
    return [
      { label: 'note', value: input.note },
      { label: 'fields', value: `${total - misses.length}/${total}` },
      { label: 'misses', value: detail || '—' },
    ];
  },
});
