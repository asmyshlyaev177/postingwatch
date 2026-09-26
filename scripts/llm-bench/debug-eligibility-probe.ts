/**
 * Diagnostic probe for the eligibility classifier. Built while chasing what
 * looked like a hard accuracy ceiling; it found instead that the old v12 prompt
 * left borderline calls unstable under sampling, which v15 fixed.
 *
 *   tsx scripts/llm-bench/debug-eligibility-probe.ts [stage]
 *
 * Stages (default: all):
 *   fn        — per-case verdicts, identify exactly WHICH cases fail
 *   sweep     — sampling-parameter grid (temperature / top_k / repeat_penalty)
 *   variance  — sampler spread over repeated runs vs T=0 determinism
 *   needle    — attention-dilution test: full text vs eligibility snippet only
 *   why       — ask the model to name the rule it applied and quote its evidence
 *
 * Reads the ACTIVE production prompt (ELIGIBILITY_PROMPT from .env), so it
 * verifies what prod will actually run — unlike grid-search.ts, which reads
 * variants from eligibility.eval.ts. Uses granite4.1:8b for speed.
 */
import '@jobbot/core/config';
import fs from 'node:fs';
import path from 'node:path';
import { Ollama } from 'ollama';
import { jsonrepair } from 'jsonrepair';

const MODEL = process.env.OLLAMA_MODEL ?? 'granite4.1:8b';
const numCtx = Number(process.env.OLLAMA_NUM_CTX ?? 16384);
const maxChars = Number(process.env.OLLAMA_MAX_PAGE_CHARS ?? 8000);
const ollama = new Ollama({ host: process.env.OLLAMA_URL ?? 'http://localhost:11434' });

const PROMPT = process.env.ELIGIBILITY_PROMPT;
if (!PROMPT) throw new Error('ELIGIBILITY_PROMPT missing from .env');

interface Case {
  url?: string;
  body: string;
  expected: boolean;
  note: string;
}
const cases: Case[] = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures/eligibility-cases.json'), 'utf8'),
);

async function ask(
  system: string,
  user: string,
  opts: { temperature?: number; json?: boolean } = {},
): Promise<string> {
  const r = await ollama.chat({
    model: MODEL,
    ...(opts.json === false ? {} : { format: 'json' }),
    options: {
      num_ctx: numCtx,
      ...(opts.temperature !== undefined && { temperature: opts.temperature }),
    },
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  });
  return r.message.content.trim();
}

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

const body = (c: Case) => `URL: test\n\n${c.body.slice(0, maxChars)}`;
const short = (c: Case) => c.note.slice(0, 52);

/** Pull the sentences that actually talk about eligibility/location. */
function eligibilitySnippet(text: string): string {
  const sentences = text.split(/(?<=[.!?])\s+/);
  const kw =
    /\b(?:eligib|citizen|visa|sponsor|clearance|reside|residency|based in|right to work|authorized to work|authorised to work|outside|relocat|permanent resident|ITAR|work permit|located in)\b/i;
  const hits = sentences.filter((s) => kw.test(s));
  return hits.join(' ').slice(0, 2000);
}

// ── Stage: identify the failing cases ────────────────────────────────────────
async function stageFn(): Promise<Case[]> {
  console.log('\n=== STAGE fn: per-case verdicts (production prompt, default temp) ===\n');
  const failures: Case[] = [];
  for (const c of cases) {
    const v = parseVerdict(await ask(PROMPT!, body(c)));
    const ok = v === c.expected;
    if (!ok) failures.push(c);
    const kind = ok ? 'ok ' : c.expected ? 'FN!' : 'FP!';
    console.log(
      `  [${kind}] expected=${c.expected ? 'TRUE ' : 'FALSE'} got=${String(v).padEnd(5)}  ${short(c)}`,
    );
  }
  console.log(`\n  → ${failures.length} failures`);
  return failures;
}

// ── Stage: full sampling-parameter sweep over all cases ──────────────────────
// Ollama defaults: temperature 0.8, top_p 0.9, top_k 40, repeat_penalty 1.1.
// For a deterministic classification task those are all questionable.
type Opts = Record<string, number> | undefined;
const SWEEPS: { name: string; opts: Opts }[] = [
  { name: 'baseline (prod)', opts: undefined },
  { name: 'T=0 greedy', opts: { temperature: 0 } },
  { name: 'T=0 top_k=1', opts: { temperature: 0, top_k: 1 } },
  { name: 'T=0 rep_pen=1.0', opts: { temperature: 0, repeat_penalty: 1.0 } },
  { name: 'T=0.2', opts: { temperature: 0.2 } },
  { name: 'T=0.5', opts: { temperature: 0.5 } },
];

// ── Stage: variance — is baseline's good run luck, or real? ──────────────────
// A single pass per config can't rank a STOCHASTIC config (default sampling)
// against a DETERMINISTIC one (T=0). Run the sampler repeatedly to get its
// spread, and T=0 twice to confirm it really is fixed.
async function stageVariance() {
  console.log('\n=== STAGE variance: baseline sampling spread vs T=0 determinism ===\n');
  const runOnce = async (opts: Opts) => {
    let correct = 0,
      fn = 0,
      fp = 0;
    for (const c of cases) {
      const v = parseVerdict(await ask(PROMPT!, body(c), opts as never));
      if (v === c.expected) correct++;
      else if (c.expected) fn++;
      else fp++;
    }
    return { acc: (correct / cases.length) * 100, fn, fp };
  };
  const report = (label: string, r: { acc: number; fn: number; fp: number }) =>
    console.log(`  ${label.padEnd(22)} ${r.acc.toFixed(1).padStart(5)}%   FN=${r.fn}  FP=${r.fp}`);

  const accs: number[] = [];
  for (let i = 1; i <= 4; i++) {
    const r = await runOnce(undefined);
    accs.push(r.acc);
    report(`baseline run ${i}`, r);
  }
  for (let i = 1; i <= 2; i++) report(`T=0 run ${i}`, await runOnce({ temperature: 0 }));

  const mean = accs.reduce((s, x) => s + x, 0) / accs.length;
  console.log(
    `\n  baseline: mean ${mean.toFixed(1)}%  min ${Math.min(...accs).toFixed(1)}%  max ${Math.max(...accs).toFixed(1)}%  (spread ${(Math.max(...accs) - Math.min(...accs)).toFixed(1)} pts)`,
  );
}

async function stageSweep() {
  console.log('\n=== STAGE sweep: sampling parameters over all 24 cases ===\n');
  console.log('  config             acc     FN  FP  null   failing cases');
  console.log('  ' + '-'.repeat(88));
  for (const { name, opts } of SWEEPS) {
    let correct = 0,
      fn = 0,
      fp = 0,
      nul = 0;
    const failed: string[] = [];
    for (const c of cases) {
      const v = parseVerdict(await ask(PROMPT!, body(c), opts as never));
      if (v === null) nul++;
      if (v === c.expected) correct++;
      else {
        if (c.expected) fn++;
        else fp++;
        failed.push(c.note.split(/[—-]/)[0].trim().slice(0, 18));
      }
    }
    const pct = ((correct / cases.length) * 100).toFixed(1);
    console.log(
      `  ${name.padEnd(18)} ${pct.padStart(5)}%  ${String(fn).padStart(2)}  ${String(fp).padStart(2)}  ${String(nul).padStart(4)}   ${failed.join(', ').slice(0, 60)}`,
    );
  }
  console.log('\n  FP = dropped a VALID global job (the costly one).');
}

// ── Stage: attention dilution — full page vs eligibility snippet only ────────
async function stageNeedle(failures: Case[]) {
  console.log('\n=== STAGE needle: full text vs eligibility-snippet-only (T=0) ===\n');
  for (const c of failures) {
    const snip = eligibilitySnippet(c.body);
    const full = parseVerdict(await ask(PROMPT!, body(c), { temperature: 0 }));
    const only = parseVerdict(await ask(PROMPT!, `URL: test\n\n${snip}`, { temperature: 0 }));
    const flag = only === c.expected && full !== c.expected ? '  <-- SNIPPET FIXES IT' : '';
    console.log(
      `  expected=${c.expected ? 'TRUE ' : 'FALSE'}  full=${String(full).padEnd(5)} snippet=${String(only).padEnd(5)}` +
        `  [${c.body.length}→${snip.length} chars]${flag}  ${short(c)}`,
    );
    if (snip.length < 400) console.log(`        snippet: "${snip.slice(0, 300)}"`);
  }
}

// ── Stage: let the model explain itself ──────────────────────────────────────
async function stageWhy(failures: Case[]) {
  console.log('\n=== STAGE why: model self-explanation on failures ===\n');
  const explain = PROMPT!.replace(
    /Return ONLY:.*$/s,
    'Output JSON with three fields IN THIS ORDER: "quotedPhrase" (the exact phrase from the posting that matches <true_if>, or "none"), "ruleApplied" (which numbered rule decided it), "requiresGovEligibility" (true/false).',
  );
  for (const c of failures) {
    const raw = await ask(explain, body(c), { temperature: 0 });
    console.log(
      `  ${short(c)}\n    expected=${c.expected}  →  ${raw.replace(/\s+/g, ' ').slice(0, 300)}\n`,
    );
  }
}

async function main() {
  const stage = process.argv[2] ?? 'all';
  console.log(`model=${MODEL} numCtx=${numCtx} maxChars=${maxChars} cases=${cases.length}`);
  let failures: Case[] = [];
  if (stage === 'all' || stage === 'fn') failures = await stageFn();
  if (!failures.length && stage !== 'fn') {
    failures = cases.filter((c) => /Zinc Heron|Cinder Meadow|Onyx Falcon AWS/.test(c.note));
  }
  if (stage === 'all' || stage === 'sweep') await stageSweep();
  if (stage === 'all' || stage === 'variance') await stageVariance();
  if (stage === 'all' || stage === 'needle') await stageNeedle(failures);
  if (stage === 'all' || stage === 'why') await stageWhy(failures);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
