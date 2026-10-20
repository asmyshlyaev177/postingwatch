/**
 * Measures the decision-model pre-screen over the bench fixtures and a seeded store sample.
 * With neither --questions nor --prompt it asks what production sends: the configured PRESCREEN_PROMPT.
 *   pnpm probe-prescreen [--no-store] [--seed n] [--model m] [--questions file.json | --prompt file.txt] [--out rows.json]
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { config } from '@postingwatch/core/config';
import { withApplyQuestions, type ApplyQuestion } from '@postingwatch/core/apply-questions';
import {
  askPrescreen,
  buildPrescreenQuestions,
  prescreenVerdict,
  PRESCREEN_FIELDS,
  type PrescreenAnswers,
  type PrescreenField,
  type PrescreenQuestions,
} from '@postingwatch/core/prescreen';
import {
  DEFAULT_PRESCREEN_QUESTIONS,
  parsePrescreenPrompt,
} from '@postingwatch/core/prescreen-prompt';
import { loadCases, makeProgress } from './eval-harness.js';

type Label =
  | 'passed'
  | 'isJob=false'
  | 'requiresGovEligibility=true'
  | 'belowMinSalary=true'
  | 'lang=required'
  | 'bench';
type Expected = Partial<Record<PrescreenField, boolean>>;
type QuestionSource = (typeof DEFAULT_PRESCREEN_QUESTIONS)[PrescreenField];

interface ProbeCase {
  name: string;
  label: Label;
  text: string;
  expected: Expected;
}

interface ProbeRow {
  name: string;
  label: Label;
  expected: Expected;
  answers: PrescreenAnswers | null;
  cost: number;
  ms: number;
}

interface BenchFixture {
  name: string;
  body: string;
  applyQuestions?: ApplyQuestion[];
  expected: Partial<Record<string, boolean>>;
}

interface StoreSample {
  label: Exclude<Label, 'bench'>;
  column: 'status' | 'reason';
  size: number;
  expected: Expected;
}

const CONCURRENCY = 6;
const STORE_DAYS = 30;
const MIN_TEXT_CHARS = 300;
// A broken endpoint answers null for most calls; past this share the run is not a measurement.
const MAX_NULL_SHARE = 0.1;
const ALL_GATES = { isRemote: true, requiresOtherLanguage: true, belowMinSalary: true };
const BENCH_FIXTURES = ['merged-cases.json', 'merged-form-cases.json', 'merged-review-cases.json'];
const BENCH_FIELDS = [
  'isJob',
  'isRemote',
  'requiresGovEligibility',
  'requiresOtherLanguage',
  'belowMinSalary',
] as const;
const LABEL_ORDER: Label[] = [
  'passed',
  'isJob=false',
  'requiresGovEligibility=true',
  'belowMinSalary=true',
  'lang=required',
  'bench',
];
// Labels the posting as a job to keep, so any drop of one counts as a wrong drop.
const GOOD_LABELS: ReadonlySet<Label> = new Set(['passed', 'bench']);

// Store labels are the GLM gate's verdicts, not hand labels: a disagreement is read by hand before it counts as a miss.
const STORE_SAMPLES: StoreSample[] = [
  {
    label: 'passed',
    column: 'status',
    size: 60,
    expected: {
      isJob: true,
      isRemote: true,
      requiresGovEligibility: false,
      requiresOtherLanguage: false,
      belowMinSalary: false,
    },
  },
  { label: 'isJob=false', column: 'reason', size: 60, expected: { isJob: false } },
  {
    label: 'requiresGovEligibility=true',
    column: 'reason',
    size: 40,
    expected: { isJob: true, requiresGovEligibility: true },
  },
  {
    label: 'belowMinSalary=true',
    column: 'reason',
    size: 40,
    expected: { isJob: true, belowMinSalary: true },
  },
  {
    label: 'lang=required',
    column: 'reason',
    size: 40,
    expected: { isJob: true, requiresOtherLanguage: true },
  },
];

const STORE_TEXT_SQL =
  "coalesce(json_extract(facts,'$.description'), json_extract(facts,'$.text'))";

function parseCli() {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const { values } = parseArgs({
    args,
    options: {
      'no-store': { type: 'boolean', default: false },
      seed: { type: 'string', default: '1' },
      model: { type: 'string' },
      questions: { type: 'string' },
      prompt: { type: 'string' },
      out: { type: 'string' },
    },
  });
  const seed = Number(values.seed);
  if (!Number.isInteger(seed)) throw new Error(`--seed must be an integer, got ${values.seed}`);
  if (values.questions && values.prompt) throw new Error('pass --questions or --prompt, not both');
  return {
    isStoreSkipped: values['no-store'],
    seed,
    model: values.model,
    questionsFile: values.questions,
    promptFile: values.prompt,
    out: values.out,
  };
}

function loadBenchCases(): ProbeCase[] {
  return BENCH_FIXTURES.flatMap((file) =>
    loadCases<BenchFixture>(file).map((c) => {
      const expected: Expected = { isJob: true };
      for (const field of BENCH_FIELDS) {
        if (typeof c.expected[field] === 'boolean') expected[field] = c.expected[field];
      }
      return {
        name: c.name,
        label: 'bench' as const,
        text: withApplyQuestions(c.body, c.applyQuestions),
        expected,
      };
    }),
  );
}

function querySqlite<T>(sql: string): T[] {
  const dbFile = path.join(config.dataDir, 'postingwatch.db');
  const out = execFileSync('sqlite3', ['-readonly', '-json', dbFile, sql], {
    maxBuffer: 512 * 1024 * 1024,
  }).toString();
  return out.trim() ? (JSON.parse(out) as T[]) : [];
}

/** Ids ordered by a seeded hash, so two runs with one seed compare the same rows. */
function pickSeededIds(ids: number[], seed: number, size: number): number[] {
  const rank = (id: number) => createHash('sha256').update(`${seed}:${id}`).digest('hex');
  return ids
    .map((id) => ({ id, key: rank(id) }))
    .sort((a, b) => a.key.localeCompare(b.key))
    .slice(0, size)
    .map((r) => r.id);
}

function selectSampleIds(sample: StoreSample, seed: number): number[] {
  const cutoff = Date.now() - STORE_DAYS * 86_400_000;
  const rows = querySqlite<{ id: number }>(
    `SELECT id FROM jobs WHERE ${sample.column} = '${sample.label}' AND classified_at >= ${cutoff} ` +
      `AND length(${STORE_TEXT_SQL}) >= ${MIN_TEXT_CHARS}`,
  );
  return pickSeededIds(
    rows.map((r) => r.id),
    seed,
    sample.size,
  );
}

function parseForm(form: string | null): ApplyQuestion[] | undefined {
  if (!form) return undefined;
  const parsed: unknown = JSON.parse(form);
  return Array.isArray(parsed) ? (parsed as ApplyQuestion[]) : undefined;
}

function loadStoreSample(sample: StoreSample, seed: number): ProbeCase[] {
  const ids = selectSampleIds(sample, seed);
  if (ids.length === 0) return [];
  const rows = querySqlite<{ id: number; title: string | null; text: string; form: string | null }>(
    `SELECT id, title, ${STORE_TEXT_SQL} AS text, json_extract(facts,'$.applyQuestions') AS form ` +
      `FROM jobs WHERE id IN (${ids.join(',')})`,
  );
  return rows.map((r) => ({
    name: `store#${r.id} ${r.title ?? ''}`.trim(),
    label: sample.label,
    text: withApplyQuestions(`${r.title ?? ''}\n\n${r.text}`, parseForm(r.form)),
    expected: sample.expected,
  }));
}

function isQuestionSource(value: unknown): value is QuestionSource {
  if (!value || typeof value !== 'object') return false;
  const v = value as { instructions?: unknown; criteria?: { true?: unknown; false?: unknown } };
  return (
    typeof v.instructions === 'string' &&
    typeof v.criteria?.true === 'string' &&
    typeof v.criteria?.false === 'string'
  );
}

/** A variant file overrides some fields' wording; the rest stay the defaults. */
function loadVariantQuestions(file: string): PrescreenQuestions {
  const variant: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!variant || typeof variant !== 'object')
    throw new Error(`${file}: expected an object keyed by field`);
  const merged = { ...DEFAULT_PRESCREEN_QUESTIONS };
  for (const [field, question] of Object.entries(variant)) {
    if (!PRESCREEN_FIELDS.includes(field as PrescreenField))
      throw new Error(`${file}: unknown field ${field}`);
    if (!isQuestionSource(question))
      throw new Error(`${file}: ${field} needs instructions and criteria.true/false strings`);
    merged[field as PrescreenField] = question;
  }
  return buildPrescreenQuestions(merged);
}

/** A whole PRESCREEN_PROMPT text, as settings.jsonc would hold it. */
function loadPromptQuestions(file: string): PrescreenQuestions {
  try {
    return buildPrescreenQuestions(parsePrescreenPrompt(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    throw new Error(`${file}: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }
}

function loadQuestions(cli: { questionsFile?: string; promptFile?: string }): PrescreenQuestions {
  if (cli.promptFile) return loadPromptQuestions(cli.promptFile);
  if (cli.questionsFile) return loadVariantQuestions(cli.questionsFile);
  return buildPrescreenQuestions();
}

async function runCases(
  cases: ProbeCase[],
  options: { questions: PrescreenQuestions; model?: string },
): Promise<ProbeRow[]> {
  const progress = makeProgress(cases.length);
  const rows: ProbeRow[] = new Array(cases.length);
  let next = 0;
  const work = async () => {
    while (next < cases.length) {
      const i = next++;
      const c = cases[i];
      const t0 = Date.now();
      const result = await askPrescreen(c.text, options).catch(() => null);
      const ms = Date.now() - t0;
      rows[i] = {
        name: c.name,
        label: c.label,
        expected: c.expected,
        answers: result?.answers ?? null,
        cost: result?.cost ?? 0,
        ms,
      };
      progress(c.label, result ? 'ok' : 'null', c.name);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, work));
  return rows;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

function printHeader(rows: ProbeRow[]): void {
  const bench = rows.filter((r) => r.label === 'bench').length;
  const errors = rows.filter((r) => !r.answers).length;
  const cost = rows.reduce((sum, r) => sum + r.cost, 0);
  const ms = rows.map((r) => r.ms);
  console.log(
    `cases ${rows.length} (bench ${bench}, store ${rows.length - bench})  errors ${errors}  ` +
      `cost $${cost.toFixed(4)}  p50 ${percentile(ms, 0.5)}ms  p90 ${percentile(ms, 0.9)}ms\n`,
  );
}

function printAccuracy(rows: ProbeRow[]): void {
  console.log(
    `${'field'.padEnd(24)}${'labelled'.padStart(9)}${'acc@0.5'.padStart(9)}${'missed'.padStart(8)}${'false+'.padStart(8)}`,
  );
  for (const field of PRESCREEN_FIELDS) {
    const scored = rows.filter((r) => r.answers && typeof r.expected[field] === 'boolean');
    const missed = scored.filter(
      (r) => r.expected[field] === true && r.answers![field] < 0.5,
    ).length;
    const falseAlarm = scored.filter(
      (r) => r.expected[field] === false && r.answers![field] >= 0.5,
    ).length;
    const accuracy = scored.length ? (scored.length - missed - falseAlarm) / scored.length : 0;
    console.log(
      `${field.padEnd(24)}${String(scored.length).padStart(9)}${`${(accuracy * 100).toFixed(1)}%`.padStart(9)}` +
        `${String(missed).padStart(8)}${String(falseAlarm).padStart(8)}`,
    );
  }
  console.log('');
}

/** isJob and isRemote are kept when true; the three restrictions are kept when false. */
function isKeepLabel(field: PrescreenField, expected: Expected): boolean {
  const value = expected[field];
  if (typeof value !== 'boolean') return false;
  const isKeptWhenTrue = field === 'isJob' || field === 'isRemote';
  return value === isKeptWhenTrue;
}

interface Drop {
  row: ProbeRow;
  field: PrescreenField;
  probability: number;
}

function collectDrops(rows: ProbeRow[]): Drop[] {
  return rows.flatMap((row) => {
    const verdict = row.answers ? prescreenVerdict(row.answers, ALL_GATES) : null;
    return verdict ? [{ row, ...verdict }] : [];
  });
}

function printDrops(drops: Drop[]): void {
  console.log(
    `${'pre-screen drop'.padEnd(24)}${'drops'.padStart(7)}${'wrong'.padStart(7)}  wrong drops`,
  );
  for (const field of PRESCREEN_FIELDS) {
    const fieldDrops = drops.filter((d) => d.field === field);
    const wrong = fieldDrops.filter((d) => isKeepLabel(field, d.row.expected));
    const names = wrong
      .map((d) => `${d.row.name.slice(0, 50)} (${d.probability.toFixed(2)})`)
      .join('; ');
    console.log(
      `${field.padEnd(24)}${String(fieldDrops.length).padStart(7)}${String(wrong.length).padStart(7)}  ${names}`,
    );
  }
  console.log('');
}

function printSummary(rows: ProbeRow[], drops: Drop[]): void {
  const share = rows.length ? (drops.length / rows.length) * 100 : 0;
  const wrongGood = drops.filter(
    (d) => GOOD_LABELS.has(d.row.label) && isKeepLabel(d.field, d.row.expected),
  ).length;
  console.log(
    `skip GLM ${drops.length}/${rows.length} (${share.toFixed(1)}%)  labelled-good jobs wrongly dropped ${wrongGood}`,
  );
  const perLabel = LABEL_ORDER.map((label) => {
    const total = rows.filter((r) => r.label === label).length;
    const dropped = drops.filter((d) => d.row.label === label).length;
    return `${label} ${dropped}/${total}`;
  });
  console.log(`dropped by label: ${perLabel.join('  ')}`);
}

async function main(): Promise<void> {
  const cli = parseCli();
  const questions = loadQuestions(cli);
  const storeCases = cli.isStoreSkipped
    ? []
    : STORE_SAMPLES.flatMap((s) => loadStoreSample(s, cli.seed));
  const cases = [...loadBenchCases(), ...storeCases];
  const rows = await runCases(cases, { questions, model: cli.model });
  const drops = collectDrops(rows);
  printHeader(rows);
  printAccuracy(rows);
  printDrops(drops);
  printSummary(rows, drops);
  if (cli.out) fs.writeFileSync(cli.out, JSON.stringify(rows, null, 2));
  const nullShare = rows.filter((r) => !r.answers).length / Math.max(1, rows.length);
  if (nullShare > MAX_NULL_SHARE) {
    console.error(
      `\n${(nullShare * 100).toFixed(1)}% of calls returned null — endpoint broken, not a clean run`,
    );
    process.exitCode = 1;
  }
}

await main();
