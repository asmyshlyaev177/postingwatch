/**
 * Grid search over model × prompt × temperature for the eligibility classifier.
 *
 *   tsx scripts/llm-bench/grid-search.ts
 *   MODELS=a,b PROMPTS=v12-xml-country-gate,v15-truthif-first-order TEMPS=0,0.8 REPS=3 tsx ...
 *
 * Prompt variants are read straight out of eligibility.eval.ts so the two files
 * can't drift. T=0 is deterministic, so it always runs 1 rep regardless of REPS;
 * T>0 runs REPS and averages (a single sampled run is not a measurement — the
 * same config was observed spanning 12.5 accuracy points across runs).
 *
 * Ranking: fewest FP first (dropping a VALID worldwide job is the costly
 * mistake), then highest accuracy, then fastest.
 */
import '@jobbot/core/config';
import fs from 'node:fs';
import path from 'node:path';
import { Ollama } from 'ollama';
import { jsonrepair } from 'jsonrepair';

const numCtx = Number(process.env.OLLAMA_NUM_CTX ?? 16384);
const maxChars = Number(process.env.OLLAMA_MAX_PAGE_CHARS ?? 8000);
const ollama = new Ollama({ host: process.env.OLLAMA_URL ?? 'http://localhost:11434' });

const MODELS = (process.env.MODELS ?? 'granite4.1:8b,hf.co/ibm-granite/granite-4.1-8b-GGUF:Q2_K')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const TEMPS = (process.env.TEMPS ?? '0')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => !Number.isNaN(n));
const REPS = Number(process.env.REPS ?? 3);

// ── Prompt variants, scraped from the eval file ──────────────────────────────
const EVAL_SRC = fs.readFileSync(path.resolve(import.meta.dirname, 'eligibility.eval.ts'), 'utf8');
function extractPrompt(key: string): string {
  const marker = `'${key}': \``;
  const start = EVAL_SRC.indexOf(marker);
  if (start === -1) throw new Error(`prompt variant not found: ${key}`);
  const bodyStart = start + marker.length;
  return EVAL_SRC.slice(bodyStart, EVAL_SRC.indexOf('`,\n', bodyStart));
}
const PROMPT_KEYS = (
  process.env.PROMPTS ??
  'v9-default-false,v12-xml-country-gate,v14-rule1-residency-override,v15-truthif-first-order,v18-merged-order-and-override'
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

interface Case {
  body: string;
  expected: boolean;
  note: string;
}
const cases: Case[] = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures/eligibility-cases.json'), 'utf8'),
);

function parseVerdict(content: string): boolean | null {
  try {
    const val = (JSON.parse(jsonrepair(content)) as Record<string, unknown>).requiresGovEligibility;
    const s = String(val).toLowerCase().trim();
    if (val === true || s === 'true' || s === 'yes') return true;
    if (val === false || s === 'false' || s === 'no') return false;
    return null;
  } catch {
    return null;
  }
}

interface Result {
  model: string;
  prompt: string;
  temp: number;
  acc: number;
  fn: number;
  fp: number;
  nul: number;
  latencyMs: number;
  fails: Set<string>;
}

async function runPass(model: string, prompt: string, temp: number) {
  let correct = 0,
    fn = 0,
    fp = 0,
    nul = 0,
    totalMs = 0;
  const fails = new Set<string>();
  for (const c of cases) {
    const r = await ollama.chat({
      model,
      format: 'json',
      options: { num_ctx: numCtx, temperature: temp },
      messages: [
        { role: 'system', content: prompt },
        { role: 'user', content: `URL: test\n\n${c.body.slice(0, maxChars)}` },
      ],
    });
    totalMs += ((r.total_duration ?? 0) - (r.load_duration ?? 0)) / 1e6;
    const v = parseVerdict(r.message.content.trim());
    if (v === null) nul++;
    if (v === c.expected) correct++;
    else {
      if (c.expected) fn++;
      else fp++;
      fails.add(c.note.split('—')[0].trim().slice(0, 16));
    }
  }
  return { correct, fn, fp, nul, totalMs, fails };
}

async function main() {
  const combos = MODELS.length * PROMPT_KEYS.length * TEMPS.length;
  console.log(
    `grid: ${MODELS.length} models × ${PROMPT_KEYS.length} prompts × ${TEMPS.length} temps = ${combos} combos, ${cases.length} cases each`,
  );
  console.log(`models: ${MODELS.join(', ')}`);
  console.log(`prompts: ${PROMPT_KEYS.join(', ')}`);
  console.log(`temps: ${TEMPS.join(', ')}   reps(T>0)=${REPS}\n`);

  const results: Result[] = [];
  let done = 0;
  for (const model of MODELS) {
    // warm-up so the first timed call doesn't eat model load
    await ollama
      .chat({ model, messages: [{ role: 'user', content: 'hi' }], options: { num_ctx: numCtx } })
      .catch(() => {});
    for (const key of PROMPT_KEYS) {
      const prompt = extractPrompt(key);
      for (const temp of TEMPS) {
        const reps = temp === 0 ? 1 : REPS;
        let accSum = 0,
          fnSum = 0,
          fpSum = 0,
          nulSum = 0,
          msSum = 0;
        const allFails = new Set<string>();
        for (let i = 0; i < reps; i++) {
          const r = await runPass(model, prompt, temp);
          accSum += (r.correct / cases.length) * 100;
          fnSum += r.fn;
          fpSum += r.fp;
          nulSum += r.nul;
          msSum += r.totalMs / cases.length;
          r.fails.forEach((f) => allFails.add(f));
        }
        results.push({
          model,
          prompt: key,
          temp,
          acc: accSum / reps,
          fn: fnSum / reps,
          fp: fpSum / reps,
          nul: nulSum / reps,
          latencyMs: msSum / reps,
          fails: allFails,
        });
        done++;
        process.stderr.write(
          `\r[${done}/${combos}] ${model.slice(-14)} ${key.slice(0, 14)} T=${temp} → acc ${(accSum / reps).toFixed(1)}% FP ${(fpSum / reps).toFixed(1)}      `,
        );
      }
    }
  }
  process.stderr.write('\n');

  // FP first (costly), then accuracy, then speed.
  results.sort((a, b) => a.fp - b.fp || b.acc - a.acc || a.latencyMs - b.latencyMs);

  console.log('\n' + '='.repeat(112));
  console.log(
    ['model', 'prompt', 'T', 'acc%', 'FN', 'FP', 'null', 'ms/call', 'failing']
      .map((h, i) => h.padEnd([20, 30, 5, 7, 5, 5, 5, 9, 20][i]))
      .join(''),
  );
  console.log('-'.repeat(112));
  for (const r of results) {
    console.log(
      [
        (r.model.includes('Q2_K') ? '8b-Q2_K' : r.model).padEnd(20),
        r.prompt.padEnd(30),
        String(r.temp).padEnd(5),
        r.acc.toFixed(1).padEnd(7),
        r.fn.toFixed(1).padEnd(5),
        r.fp.toFixed(1).padEnd(5),
        r.nul.toFixed(1).padEnd(5),
        r.latencyMs.toFixed(0).padEnd(9),
        [...r.fails].join(',').slice(0, 34),
      ].join(''),
    );
  }
  console.log('='.repeat(112));
  console.log('\nSorted by: fewest FP (dropping a VALID job = costly), then accuracy, then speed.');
  console.log('T=0 rows are deterministic (1 pass). T>0 rows are means over REPS passes.');
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
