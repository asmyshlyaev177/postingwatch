/**
 * One-off: run the relevance gate (MERGED_PROMPT area + workSplit, then scoreRelevance) over stored
 * postings under the settings file SETTINGS_FILE names, to compare AREAS wordings before a change.
 *
 *   SETTINGS_FILE=<settings.jsonc> pnpm --filter @postingwatch/llm-bench exec tsx area-probe.ts <store-copy.db> <cases.json> <out.json>
 *
 * cases.json: [{id, group, want}], ids from the jobs table. Run it on a read-only store copy.
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { config } from '@postingwatch/core/config';
import { buildMergedPrompt } from '@postingwatch/core/merged-prompt';
import { modelUserContent } from '@postingwatch/core/llm';
import { parsedDescription, postingModelText } from '@postingwatch/core/posting-input';
import { scoreRelevance } from '@postingwatch/core/relevance-score';
import type { JobFacts } from '@postingwatch/core/types';
import { jsonrepair } from 'jsonrepair';
import { llmChat } from './llm-client.js';

type Case = { id: number; group: string; want: boolean };
const CONCURRENCY = 6;

async function probeCase(db: DatabaseSync, prompt: string, c: Case) {
  const row = db.prepare('select title, company, facts from jobs where id = ?').get(c.id) as
    | { title: string; company: string; facts: string }
    | undefined;
  if (!row) return { ...c, error: 'missing row' };
  const facts = JSON.parse(row.facts) as JobFacts;
  const text = postingModelText(parsedDescription(facts) ?? facts.text, {
    title: row.title,
    company: row.company,
    workTypes: facts.workTypes,
  }, facts.applyQuestions);
  try {
    const raw = await llmChat({ model: config.openrouter.paidModel, systemPrompt: prompt, userContent: modelUserContent(text) });
    const parsed = JSON.parse(jsonrepair(raw)) as Record<string, unknown>;
    const { isRelevant, reason } = scoreRelevance(parsed);
    return { ...c, title: row.title, isRelevant, reason };
  } catch (error) {
    return { ...c, title: row.title, error: String(error).slice(0, 200) };
  }
}

async function main(dbPath: string, casesPath: string, outPath: string) {
  // The bench client reads the key from the environment; take it from the settings file, never print it.
  process.env.OPENROUTER_API_KEY ||= config.openrouter.apiKey;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const cases = JSON.parse(fs.readFileSync(casesPath, 'utf8')) as Case[];
  const prompt = buildMergedPrompt();
  const results: unknown[] = [];
  for (let i = 0; i < cases.length; i += CONCURRENCY) {
    results.push(...(await Promise.all(cases.slice(i, i + CONCURRENCY).map((c) => probeCase(db, prompt, c)))));
    process.stderr.write(`${results.length}/${cases.length}\n`);
  }
  fs.writeFileSync(outPath, JSON.stringify(results, null, 1));
}

const [dbPath, casesPath, outPath] = process.argv.slice(2);
if (!dbPath || !casesPath || !outPath) throw new Error('usage: area-probe.ts <db> <cases.json> <out.json>');
await main(dbPath, casesPath, outPath);
