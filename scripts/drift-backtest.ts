/**
 * Replays every stored posting through the markup-drift rule, oldest first, with today's handler
 * declarations, and prints each flag it raises and when it cleared. A rule change is judged by the
 * flags it adds and drops; packages/core/src/health/CLAUDE.md has the last results.
 *
 * @example pnpm drift-backtest [--db <a copy of postingwatch.db>]
 */
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '@postingwatch/core/config';
import { healthKeyOf, hitRateOf } from '@postingwatch/core/health/handler-health';
import type { HandlerHealthState } from '@postingwatch/core/health/handler-health';
import type { JobFacts } from '@postingwatch/core/types';
import { foldParses, pageParseOf, watchedFields } from '@postingwatch/fetcher/handler-health';
import type { DriftChange, PageParse } from '@postingwatch/fetcher/handler-health';
import { allHandlers, getHandler } from '@postingwatch/fetcher/handlers/index';
import { isMainModule } from './is-main-module.js';

// The store keeps no run ids; a fetch run's postings land minutes apart, runs hours apart.
const RUN_GAP_MS = 20 * 60_000;

interface StoredRow {
  site: string;
  facts: string;
  created_at: number;
}

interface Flag {
  key: string;
  field: string;
  at: number;
  missed: number;
  missedRuns: number;
  hitRate: number | null;
  clearedAt?: number;
}

const handlersByName = new Map(allHandlers().map((h) => [h.name, h]));
const watched = new Map(allHandlers().map((h) => [h.name, watchedFields(h)]));

/** The parse the fetcher would have recorded for this posting; null where it records none. */
function parseOf(row: StoredRow): PageParse | null {
  const facts = JSON.parse(row.facts) as JobFacts & { handler?: string };
  const handler = facts.handler ? handlersByName.get(facts.handler) : undefined;
  if (!handler) return null;
  return pageParseOf(handler, facts, getHandler(`https://${row.site}/`));
}

/** Folds each run in turn and pairs every flag with the run that cleared it. */
export function replay(rows: Iterable<StoredRow>): { flags: Flag[]; runs: number; pages: number } {
  let state: HandlerHealthState = {};
  const flags: Flag[] = [];
  const open = new Map<string, Flag>();
  let run: PageParse[] = [];
  let runEnd = 0;
  let runs = 0;
  let pages = 0;

  const apply = (changes: DriftChange[], at: number) => {
    for (const change of changes) {
      const id = `${change.handler}\t${change.field}`;
      if (change.kind === 'cleared') {
        const flag = open.get(id);
        if (flag) flag.clearedAt = at;
        open.delete(id);
        continue;
      }
      const { after } = change;
      const flag = {
        key: change.handler,
        field: change.field,
        at,
        missed: after.missed,
        missedRuns: after.missedRuns,
        hitRate: hitRateOf(after),
      };
      flags.push(flag);
      open.set(id, flag);
    }
  };
  const closeRun = () => {
    if (run.length === 0) return;
    const folded = foldParses(state, run, watched, new Date(runEnd));
    state = folded.state;
    apply(folded.changes, runEnd);
    runs++;
    run = [];
  };

  for (const row of rows) {
    if (row.created_at - runEnd > RUN_GAP_MS) closeRun();
    runEnd = row.created_at;
    const parse = parseOf(row);
    if (!parse) continue;
    run.push(parse);
    pages++;
  }
  closeRun();
  return { flags, runs, pages };
}

const day = (ms: number): string => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

function printFlags({ flags, runs, pages }: ReturnType<typeof replay>): void {
  console.log(`${pages} loaded pages over ${runs} runs; ${flags.length} flags\n`);
  for (const f of flags) {
    const rate = f.hitRate === null ? '  -' : `${Math.round(f.hitRate * 100)}%`.padStart(4);
    console.log(
      `${day(f.at)}  ${healthKeyOf(f.key).padEnd(40)} ${f.field.padEnd(11)} ` +
        `${String(f.missed).padStart(3)} pages/${String(f.missedRuns).padStart(2)} runs  hit ${rate}  ` +
        `cleared ${f.clearedAt ? day(f.clearedAt) : 'never'}`,
    );
  }
}

if (isMainModule(import.meta.url)) {
  const at = process.argv.indexOf('--db');
  const file = at === -1 ? path.join(config.dataDir, 'postingwatch.db') : process.argv[at + 1];
  const db = new Database(file, { readonly: true, fileMustExist: true });
  const rows = db
    .prepare('SELECT site, facts, created_at FROM jobs ORDER BY created_at, id')
    .iterate() as Iterable<StoredRow>;
  printFlags(replay(rows));
  db.close();
}
