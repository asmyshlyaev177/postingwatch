/**
 * RELEVANCE prompt variants, scored on accuracy plus a recall-weighted fitness.
 *
 *   pnpm exec evalite run relevance            # just this bench
 *   pnpm eval / pnpm eval:run                  # watch UI :3006 / all benches
 *
 * Relevance is categorical — the model emits an `area` that parseAreaVerdict
 * maps to a boolean — so this keeps its own object output and columns instead
 * of the shared boolean helpers.
 */
import { evalite } from 'evalite';
import {
  loadCases,
  makeProgress,
  runPrompt,
  trialCount,
  accuracyOf,
  recallWeightOf,
} from './eval-harness.js';
import { PROMPTS, parseAreaVerdict } from './relevance-prompts.js';

interface Case {
  url: string;
  body: string;
  expected: boolean;
  note: string;
}

const cases = loadCases<Case>('relevance-cases.json');
const minChars = Number(process.env.RELEVANCE_MIN_CHARS ?? 800);

type Output = { verdict: boolean | null; area: string | null; skipped: boolean };
type Variant = { name: string; prompt: string };

// EVAL_PROMPTS=v17-be-demote,v18-stack-extract benches a subset — a full sweep
// of every variant is ~25 min of local model time when you only changed one.
const only = (process.env.EVAL_PROMPTS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const variants = Object.entries(PROMPTS)
  .filter(([name]) => only.length === 0 || only.includes(name))
  .map(([name, prompt]) => ({
    name,
    input: { name, prompt },
  }));

const progress = makeProgress(cases.length * variants.length * trialCount);

evalite.each<Variant>(variants)('relevance', {
  trialCount,
  data: async () =>
    cases.map((c) => ({ input: { body: c.body, note: c.note, url: c.url }, expected: c.expected })),

  task: async (input, variant): Promise<Output> => {
    // Mirror production: bodies below the min skip the LLM and pass as relevant
    // (sparse partial-hydration pages the small model can't classify).
    if (input.body.length < minChars) {
      progress(variant.name, 'skip', input.note);
      return { verdict: true, area: null, skipped: true };
    }
    const content = await runPrompt(variant.prompt, input.body);
    // v18 scores the extracted stacks against the body (backend-tilt phrases);
    // the other variants ignore the second argument.
    const { verdict, area } = parseAreaVerdict(content, input.body);
    progress(variant.name, area ?? String(verdict), input.note);
    return { verdict, area, skipped: false };
  },

  scorers: [
    { name: 'accuracy', scorer: ({ output, expected }) => accuracyOf(output.verdict, expected) },
    {
      name: 'recall-weighted',
      description: 'hit=1, false-positive=0.5, missed-frontend(FN)=0',
      // costlyClass=true: never miss a real frontend role.
      scorer: ({ output, expected }) => recallWeightOf(output.verdict, expected, true),
    },
  ],

  columns: ({ input, output, expected }) => [
    { label: 'expected', value: expected ? 'pass' : 'fail' },
    {
      label: 'area',
      value: output.area ?? (output.skipped ? '(skipped <minChars)' : '(unparsed)'),
    },
    {
      label: 'verdict',
      value: output.verdict === null ? 'null' : output.verdict ? 'pass' : 'fail',
    },
    { label: 'note', value: input.note },
  ],
});
