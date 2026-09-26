/**
 * The MERGED prompt — the single call answering every gate on the paid route
 * (src/merged-prompt.ts). The local route keeps its six prompts and their own
 * benches, since an 8b measurably loses accuracy asked all seven facts at once.
 *
 * The prompt under test comes from buildMergedPrompt(), so it is exactly what
 * production sends and editing MERGED_PROMPT needs no code change.
 *
 *   pnpm eval:merged                                 # production's paid model
 *   EVAL_MODELS=a,b,c pnpm eval:merged               # head-to-head, one table
 *   EVAL_PROVIDER=ollama EVAL_MODELS=granite4.1:8b \
 *     pnpm eval:merged                               # merging's local cost
 *
 * OpenRouter needs OPENROUTER_API_KEY.
 */
import { evalite } from 'evalite';
import {
  loadCases,
  makeProgress,
  classifyJson,
  trialCount,
  resolveProvider,
} from './eval-harness.js';
import { config } from '@jobbot/core/config';
import { buildMergedPrompt, hasMergedFacts } from '@jobbot/core/merged-prompt';
import { scoreRemote } from '@jobbot/core/remote-scope';
import { scoreRelevance } from '@jobbot/core/relevance-score';

/** Only the fields a case actually labels are graded. */
type Field =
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
  expected: Partial<Record<Field, boolean>>;
  note?: string;
}

// The applicant's ALLOWED_LOCATIONS / threshold, pinned so the bench score doesn't
// move when .env does (same as isremote.eval.ts).
const ALLOWED = ['georgia', 'tbilisi'];
const MIN_LOCATIONS = 3;

// Defaults to OpenRouter, the paid route's provider. Comma-separated models
// give a head-to-head in one table; EVAL_MODEL stays valid for a single one.
const MODELS = (process.env.EVAL_MODELS ?? process.env.EVAL_MODEL ?? config.openrouter.paidModel)
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);
const PROVIDER = resolveProvider('openrouter');

const cases = loadCases<Case>('merged-cases.json');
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
      input: { body: c.body, url: c.url, note: c.note ?? c.name },
      expected: c.expected satisfies Expected,
    })),

  task: async (input, variant): Promise<Verdict> => {
    const parsed = await classifyJson({
      prompt: buildMergedPrompt(),
      text: input.body,
      truncate: true,
      model: variant.model,
      provider: PROVIDER,
    });
    // A well-formed but EMPTY object is a non-answer, not a set of false verdicts
    // — grading it as such would credit the model for fields it never emitted.
    if (!parsed || !hasMergedFacts(parsed)) {
      progress(variant.name, 'null', input.note);
      return { got: {}, parsed: false };
    }
    const remote = scoreRemote(parsed, input.body, ALLOWED, MIN_LOCATIONS);
    const rel = scoreRelevance(parsed, input.body);
    const got: Record<Field, boolean> = {
      isRemote: remote.isRemote,
      geoOk: remote.geoOk,
      isRelevant: rel.isRelevant,
      requiresGovEligibility: parsed.requiresGovEligibility === true,
      requiresOtherLanguage: parsed.requiresOtherLanguage === true,
      belowMinSalary: parsed.belowMinSalary === true,
    };
    progress(
      variant.name,
      `${remote.isRemote ? 'remote' : 'onsite'}/${remote.geoOk ? 'reach' : 'geo'}`,
      `${input.note} [${remote.locations.join(', ')}]`,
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
