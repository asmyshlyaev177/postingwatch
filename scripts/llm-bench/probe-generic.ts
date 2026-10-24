/**
 * Scores the merged prompt's isRemote over fixtures/generic-cases.json: careers pages no board
 * handler knows, each with its stripped page text, the owner's label and the page line it rests on.
 *
 *   pnpm --filter @postingwatch/llm-bench probe-generic [--input names|page] [--jev] [--out rows.json]
 *   pnpm --filter @postingwatch/llm-bench probe-generic --add <url> --expect remote|in-person [--text page.txt] [--note "..."]
 *
 * `names` is what production sends (page text + EXTRACT_MODEL names), `page` the text alone, `--jev`
 * scores the pre-screen's drop rule too. `--add` needs `--text` for a JS-rendered page (a plain GET
 * misses what scripts render). The 2026-10-24 figures are in packages/core/src/CLAUDE.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import * as cheerio from 'cheerio';
import { config } from '@postingwatch/core/config';
import { buildMergedPrompt } from '@postingwatch/core/merged-prompt';
import { postingModelText } from '@postingwatch/core/posting-input';
import { askPrescreen, PRESCREEN_DROP } from '@postingwatch/core/prescreen';
import { extractJobNames } from '@postingwatch/core/job-names';
import { scoreRemote } from '@postingwatch/core/remote-scope';
import { classifyJson, loadCases, makeProgress } from './eval-harness.js';

interface GenericCase {
  name: string;
  url: string;
  body: string;
  expected: { isRemote: boolean };
  note?: string;
}
type Input = 'names' | 'page';
interface Row {
  name: string;
  expected: boolean;
  names: { title?: string; company?: string } | null;
  isRemote: boolean | null;
  jev: number | null;
}

const FIXTURE = 'generic-cases.json';
const fixturePath = path.resolve(import.meta.dirname, 'fixtures', FIXTURE);
// The bench client reads the key from the environment; production reads it from settings.jsonc.
process.env.OPENROUTER_API_KEY ??= config.openrouter.apiKey;

function pageTextOf(html: string): string {
  const $ = cheerio.load(html);
  $('script,style,noscript,nav,footer,header,form,svg').remove();
  return $('body').text().replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

async function addCase(url: string, expect: string, textFile?: string, note?: string): Promise<void> {
  if (expect !== 'remote' && expect !== 'in-person') throw new Error('--expect remote|in-person');
  const body = textFile
    ? fs.readFileSync(textFile, 'utf8')
    : pageTextOf(await (await fetch(url, { signal: AbortSignal.timeout(30_000) })).text());
  if (body.length < 200) throw new Error(`page text is ${body.length} chars; pass --text with the rendered text`);
  const cases = loadCases<GenericCase>(FIXTURE);
  const name = `generic-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${new URL(url).host}`;
  cases.push({ name, url, body, expected: { isRemote: expect === 'remote' }, note: note ?? '' });
  fs.writeFileSync(fixturePath, `${JSON.stringify(cases, null, 1)}\n`);
  console.log(`added ${name} (${body.length} chars) → ${cases.length} cases`);
}

async function runCase(c: GenericCase, input: Input, jev: boolean, prompt: string): Promise<Row> {
  const body = c.body.slice(0, config.llm.maxPageChars);
  const names = input === 'names' ? await extractJobNames(c.url, body) : null;
  const text = postingModelText(body, { title: names?.title, company: names?.company });
  const parsed = await classifyJson({ prompt, text });
  const isRemote = parsed?.isRemote === undefined ? null : scoreRemote(parsed).isRemote;
  const pre = jev ? await askPrescreen(text) : null;
  return { name: c.name, expected: c.expected.isRemote, names, isRemote, jev: pre?.answers.isRemote ?? null };
}

function tally(label: string, rows: Row[], verdict: (r: Row) => boolean | null): string {
  const scored = rows.filter((r) => verdict(r) !== null);
  const ok = scored.filter((r) => verdict(r) === r.expected).length;
  const wrongPass = scored.filter((r) => verdict(r) === true && !r.expected).length;
  const wrongDrop = scored.length - ok - wrongPass;
  return `${label}: ${ok}/${scored.length} right, ${wrongPass} in-person kept, ${wrongDrop} remote lost`;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      input: { type: 'string', default: 'names' },
      jev: { type: 'boolean', default: false },
      out: { type: 'string' },
      add: { type: 'string' },
      expect: { type: 'string' },
      text: { type: 'string' },
      note: { type: 'string' },
    },
  });
  if (values.add) return addCase(values.add, values.expect ?? '', values.text, values.note);
  const input = values.input as Input;
  if (input !== 'names' && input !== 'page') throw new Error('--input names|page');
  const prompt = buildMergedPrompt();
  if (!prompt.trim()) throw new Error('MERGED_PROMPT is blank in settings.jsonc');

  const cases = loadCases<GenericCase>(FIXTURE);
  const progress = makeProgress(cases.length);
  const rows: Row[] = [];
  for (const c of cases) {
    const row = await runCase(c, input, values.jev, prompt);
    rows.push(row);
    const mark = row.isRemote === null ? '?' : row.isRemote === row.expected ? '✓' : '✗';
    progress(c.name, `${mark} ${row.isRemote ? 'remote' : 'in-person'}`, `${row.names?.title ?? '-'} / ${row.names?.company ?? '-'}`);
  }
  console.log(`\n${cases.length} cases, input=${input}, model=${config.openrouter.paidModel}`);
  console.log(tally('merged isRemote', rows, (r) => r.isRemote));
  if (values.jev) {
    const below = PRESCREEN_DROP.isRemote.below ?? 0;
    console.log(tally(`jev drop rule (P<${below})`, rows, (r) => (r.jev === null ? null : r.jev >= below)));
  }
  for (const r of rows.filter((r) => r.isRemote !== r.expected)) {
    console.log(`  ${r.isRemote === null ? 'no answer' : 'wrong'}: ${r.name} expected ${r.expected ? 'remote' : 'in-person'}`);
  }
  if (values.out) fs.writeFileSync(values.out, JSON.stringify(rows, null, 1));
}

await main();
