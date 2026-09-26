/**
 * Head-to-head model comparison: accuracy + speed on two of the bench tasks
 * (relevance = categorical, isremote = boolean) using the PRODUCTION prompts
 * from .env. Runs each model over each fixture, capturing Ollama's timing
 * fields for generation tokens/sec and per-call latency.
 *
 *   node --experimental-strip-types scripts/llm-bench/compare-models.ts
 *   MODELS=granite4.1:8b,lfm2.5:8b node ... scripts/llm-bench/compare-models.ts

 */
import '@jobbot/core/config';
import fs from 'node:fs';
import path from 'node:path';
import { Ollama } from 'ollama';
import { jsonrepair } from 'jsonrepair';
import { parseAreaVerdict } from './relevance-prompts.js';

const MODELS = (process.env.MODELS ?? 'granite4.1:8b,lfm2.5:8b').split(',').map((s) => s.trim());
const numCtx = Number(process.env.OLLAMA_NUM_CTX ?? 8192);
const maxChars = Number(process.env.OLLAMA_MAX_PAGE_CHARS ?? 8000);
const relevanceMinChars = Number(process.env.RELEVANCE_MIN_CHARS ?? 800);
const ollama = new Ollama({ host: process.env.OLLAMA_URL ?? 'http://localhost:11434' });

interface Case {
  url?: string;
  body: string;
  expected: boolean;
  note: string;
}

function loadCases(file: string): Case[] {
  const p = path.resolve(import.meta.dirname, 'fixtures', file);
  return JSON.parse(fs.readFileSync(p, 'utf8')) as Case[];
}

interface Timed {
  content: string;
  genTps: number;
  latencyMs: number;
}

async function chat(model: string, systemPrompt: string, userContent: string): Promise<Timed> {
  const r = await ollama.chat({
    model,
    format: 'json',
    options: { num_ctx: numCtx },
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
  });
  const evalCount = r.eval_count ?? 0;
  const evalDur = r.eval_duration ?? 0; // ns, generation only (excludes load)
  const total = r.total_duration ?? 0;
  const load = r.load_duration ?? 0;
  return {
    content: r.message.content.trim(),
    genTps: evalDur > 0 ? evalCount / (evalDur / 1e9) : 0,
    latencyMs: (total - load) / 1e6, // prompt-eval + generation, model already resident
  };
}

// Verdict extractors mirror each eval's task().
function parseBoolField(content: string, field: string): boolean | null {
  try {
    const val = (JSON.parse(jsonrepair(content)) as Record<string, unknown>)[field];
    const s = String(val).toLowerCase().trim();
    if (val === true || s === 'true' || s === 'yes') return true;
    if (val === false || s === 'false' || s === 'no') return false;
    return null;
  } catch {
    return null;
  }
}

const parseIsRemote = (content: string) => parseBoolField(content, 'isRemote');
const parseRequiresGov = (content: string) => parseBoolField(content, 'requiresGovEligibility');

interface TaskDef {
  name: string;
  fixture: string;
  prompt: string;
  // returns {verdict, skipped}; skipped cases count as verdict=true (prod behaviour)
  run: (model: string, c: Case) => Promise<{ verdict: boolean | null; t: Timed | null }>;
}

const relevancePrompt = process.env.RELEVANCE_PROMPT;
const isRemotePrompt = process.env.IS_REMOTE_PROMPT;
const eligibilityPrompt = process.env.ELIGIBILITY_PROMPT;
if (!relevancePrompt || !isRemotePrompt || !eligibilityPrompt) {
  throw new Error('RELEVANCE_PROMPT / IS_REMOTE_PROMPT / ELIGIBILITY_PROMPT missing from .env');
}

const tasks: TaskDef[] = [
  {
    name: 'relevance',
    fixture: 'relevance-cases.json',
    prompt: relevancePrompt,
    run: async (model, c) => {
      if (c.body.length < relevanceMinChars) return { verdict: true, t: null }; // prod skip
      const t = await chat(model, relevancePrompt, `URL: test\n\n${c.body}`);
      return { verdict: parseAreaVerdict(t.content).verdict, t };
    },
  },
  {
    name: 'isremote',
    fixture: 'isremote-cases.json',
    prompt: isRemotePrompt,
    run: async (model, c) => {
      const t = await chat(model, isRemotePrompt, `URL: test\n\n${c.body.slice(0, maxChars)}`);
      return { verdict: parseIsRemote(t.content), t };
    },
  },
  {
    // NOTE: for eligibility, expected=true means "restricted, should be
    // filtered", so the costly miss is inverted vs the other two tasks: an FP
    // here (verdict true on an expected-false case) means a VALID global job
    // got dropped — the mistake we most want to avoid. FN here just means a
    // genuinely restricted job leaked through (the regex pre-filter catches
    // the specific "outside <Country>" phrasing regardless). Read the FP
    // column, not FN, as the costly one for this row.
    name: 'eligibility',
    fixture: 'eligibility-cases.json',
    prompt: eligibilityPrompt,
    run: async (model, c) => {
      const t = await chat(model, eligibilityPrompt, `URL: test\n\n${c.body.slice(0, maxChars)}`);
      return { verdict: parseRequiresGov(t.content), t };
    },
  },
];

interface Row {
  task: string;
  model: string;
  n: number;
  correct: number;
  fn: number; // missed a positive (costly)
  fp: number;
  nullCount: number;
  tps: number[];
  latency: number[];
}

const median = (a: number[]) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);

async function main() {
  // TASKS=eligibility (or a comma list) runs a subset; default runs all.
  const taskFilter = (process.env.TASKS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const activeTasks = taskFilter.length ? tasks.filter((t) => taskFilter.includes(t.name)) : tasks;
  console.log(
    `Models: ${MODELS.join(' vs ')}   tasks: ${activeTasks.map((t) => t.name).join(',')}   num_ctx=${numCtx}\n`,
  );
  const rows: Row[] = [];

  // Model-outer loop: Ollama keeps one model resident, so grouping all calls
  // for a model together avoids reload thrash between every request.
  for (const model of MODELS) {
    for (const task of activeTasks) {
      const cases = loadCases(task.fixture);
      const row: Row = {
        task: task.name,
        model,
        n: 0,
        correct: 0,
        fn: 0,
        fp: 0,
        nullCount: 0,
        tps: [],
        latency: [],
      };
      // Warm up: first call pays model load; keep it out of the timing stats.
      await chat(model, task.prompt, 'URL: test\n\nwarmup').catch(() => {});
      let i = 0;
      for (const c of cases) {
        i += 1;
        const { verdict, t } = await task.run(model, c);
        row.n += 1;
        if (t) {
          row.tps.push(t.genTps);
          row.latency.push(t.latencyMs);
        }
        if (verdict === null) row.nullCount += 1;
        if (verdict === c.expected) row.correct += 1;
        else if (c.expected === true && verdict !== true) row.fn += 1;
        else if (c.expected === false && verdict === true) row.fp += 1;
        process.stderr.write(
          `\r[${model}] ${task.name} ${String(i).padStart(2)}/${cases.length}   ` +
            `acc ${row.correct}/${row.n}   ${t ? t.genTps.toFixed(1) + ' tok/s' : 'skip'}      `,
        );
      }
      process.stderr.write('\n');
      rows.push(row);
    }
  }

  // ── Report ──
  const pct = (n: number, d: number) => (d ? ((n / d) * 100).toFixed(1) : '—').padStart(5);
  console.log('\n' + '='.repeat(92));
  console.log(
    ['task', 'model', 'acc%', 'FN', 'FP', 'null', 'med tok/s', 'mean tok/s', 'med latency']
      .map((h, idx) => h.padEnd([10, 14, 7, 4, 4, 5, 10, 11, 12][idx]))
      .join(''),
  );
  console.log('-'.repeat(92));
  for (const r of rows) {
    console.log(
      [
        r.task.padEnd(10),
        r.model.padEnd(14),
        pct(r.correct, r.n).padEnd(7),
        String(r.fn).padEnd(4),
        String(r.fp).padEnd(4),
        String(r.nullCount).padEnd(5),
        median(r.tps).toFixed(1).padEnd(10),
        mean(r.tps).toFixed(1).padEnd(11),
        (median(r.latency) / 1000).toFixed(2) + 's',
      ].join(''),
    );
  }
  console.log('='.repeat(92));
  console.log('\nFN = missed positive (relevant / remote) — the costly miss for both tasks.');
  console.log(
    'tok/s = generation speed (excludes model load & prompt eval). latency = per call, model resident.',
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
