/**
 * Runs the MERGED prompt over ONE listing across several models and prints the
 * raw facts next to the scored verdicts. For triaging a specific posting the
 * pipeline got wrong — the bench fixtures answer "how good is this model", this
 * answers "what did each model actually say about THIS page".
 *
 *   pnpm probe-listing https://example.com/jobs/123
 *   pnpm probe-listing --file /tmp/page.txt
 *   EVAL_MODELS=a,b,c pnpm probe-listing <url>
 *
 * URL input is fetched with a plain GET and reduced to text with cheerio, so a
 * JS-rendered board needs --file with text captured from the live browser.
 */
import '@jobbot/core/config';
import fs from 'node:fs';
import * as cheerio from 'cheerio';
import { jsonrepair } from 'jsonrepair';
import { buildMergedPrompt, hasMergedFacts, MERGED_FIELDS } from '@jobbot/core/merged-prompt';
import { scoreRemote } from '@jobbot/core/remote-scope';
import { scoreRelevance } from '@jobbot/core/relevance-score';
import { llmChat } from './llm-client.js';

const MODELS = (process.env.EVAL_MODELS ?? 'openai/gpt-oss-120b')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);

const allowed = (process.env.ALLOWED_LOCATIONS ?? 'Georgia,Tbilisi')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const minLocations = Number(process.env.REMOTE_SCOPE_MIN_LOCATIONS ?? 3);
const maxChars = Number(process.env.OLLAMA_MAX_PAGE_CHARS ?? 8000);

/** Strips a fetched page down to the text the classifier would see. */
function toText(html: string): string {
  const $ = cheerio.load(html);
  $('script,style,noscript,svg').remove();
  const main = $('main').first().text() || $('body').text();
  return main.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

async function loadBody(arg: string, fileMode: boolean): Promise<string> {
  if (fileMode) return fs.readFileSync(arg, 'utf8');
  const res = await fetch(arg, {
    headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0 Safari/537.36' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`GET ${arg} → ${res.status}`);
  return toText(await res.text());
}

const args = process.argv.slice(2);
const fileMode = args[0] === '--file';
const target = fileMode ? args[1] : args[0];
if (!target) throw new Error('usage: probe-listing <url> | --file <path>');

const body = (await loadBody(target, fileMode)).slice(0, maxChars);
const prompt = buildMergedPrompt();
if (!prompt.trim()) throw new Error('MERGED_PROMPT is blank in .env');

console.log(`\nlisting: ${target}`);
console.log(`body: ${body.length} chars (cap ${maxChars})   allowed: [${allowed}] minLoc: ${minLocations}\n`);

for (const model of MODELS) {
  const t0 = Date.now();
  let raw = '';
  try {
    raw = await llmChat({
      provider: 'openrouter',
      model,
      numCtx: Number(process.env.OLLAMA_NUM_CTX ?? 8192),
      systemPrompt: prompt,
      userContent: `URL: ${fileMode ? 'test' : target}\n\n${body}`,
    });
  } catch (e) {
    console.log(`${model}\n  ERROR ${(e as Error).message}\n`);
    continue;
  }
  const ms = Date.now() - t0;

  let parsed: Record<string, unknown> | null = null;
  try {
    const p: unknown = JSON.parse(jsonrepair(raw));
    parsed = p && typeof p === 'object' ? (p as Record<string, unknown>) : null;
  } catch {
    parsed = null;
  }
  if (!parsed || !hasMergedFacts(parsed)) {
    console.log(`${model}  (${ms}ms)\n  NO FACTS — raw: ${raw.slice(0, 200)}\n`);
    continue;
  }

  const remote = scoreRemote(parsed, body, allowed, minLocations);
  const rel = scoreRelevance(parsed, body);
  console.log(`${model}  (${ms}ms)`);
  console.log(`  facts   ${MERGED_FIELDS.map((f) => `${f}=${JSON.stringify(parsed[f])}`).join(' ')}`);
  console.log(`  scored  isRemote=${remote.isRemote} geoOk=${remote.geoOk} (${remote.kind}) isRelevant=${rel.isRelevant} (${rel.reason})`);
  console.log(`  places  [${remote.locations.join(', ')}]\n`);
}
