import fs from 'node:fs';
import { config } from '@postingwatch/core/config';
import {
  PARSED_FIELDS,
  handlerHealthPath,
  handlersOfKey,
  healthKeyOf,
  hitRateOf,
  isDrifted,
  loadHandlerHealth,
} from '@postingwatch/core/health/handler-health';
import type {
  FieldHealth,
  HandlerHealthState,
  ParsedField,
} from '@postingwatch/core/health/handler-health';
import {
  MIN_PARSED_DESCRIPTION_CHARS,
  isLoaded,
  pageKindOf,
} from '@postingwatch/core/health/page-kind';
import * as fmt from '@postingwatch/core/log-formats';
import type { JobFacts } from '@postingwatch/core/types';
import { genericHandler } from './handlers/generic.js';
import { DETAIL_SOURCE, type SiteHandler } from './handlers/types.js';

/** One loaded detail page as its handler read it. */
export interface PageParse {
  handler: string;
  /** The handler whose listing found the page, when it is not `handler`. */
  listedBy?: string;
  found: ParsedField[];
  missed: ParsedField[];
  required: readonly ParsedField[];
}

// A cached source hands over every field its payload names, with no hook to ask.
const isCachedSource = (h: SiteHandler): boolean => h.detailSource?.kind === DETAIL_SOURCE.cached;

const ANSWERS_FOR: Record<ParsedField, (h: SiteHandler) => boolean> = {
  company: (h) => isCachedSource(h) || h.parseDetailPage !== undefined,
  posted: (h) => isCachedSource(h) || h.parseDetailPage !== undefined,
  description: (h) => isCachedSource(h) || h.parseDetailPage !== undefined,
  workType: (h) => isCachedSource(h) || h.parseWorkTypes !== undefined,
  location: (h) => isCachedSource(h) || h.parseLocation !== undefined,
};

const FOUND_IN: Record<ParsedField, (facts: JobFacts) => boolean> = {
  company: (facts) => Boolean(facts.company),
  posted: (facts) => Boolean(facts.posted),
  description: (facts) => (facts.description?.length ?? 0) >= MIN_PARSED_DESCRIPTION_CHARS,
  workType: (facts) => facts.workTypes !== undefined,
  location: (facts) => Boolean(facts.location),
};

const hasField = (facts: JobFacts, field: ParsedField): boolean => FOUND_IN[field](facts);

/** The fields a handler's pages are judged on: those its hooks answer for, less its unwatchedFields. */
export const watchedFields = (h: SiteHandler): ParsedField[] =>
  PARSED_FIELDS.filter((field) => ANSWERS_FOR[field](h) && !h.unwatchedFields?.includes(field));

/** Null for a page no one board's markup explains: a wall, a shell, the generic handler's. */
export function pageParseOf(
  handler: SiteHandler,
  facts: JobFacts,
  listedBy: SiteHandler = handler,
): PageParse | null {
  // It reads hundreds of unrelated boards, so a field it misses says nothing of one markup.
  if (handler === genericHandler) return null;
  const kind = pageKindOf({
    statusOnly: false,
    botBlocked: facts.botWall !== undefined,
    textChars: facts.text.length,
    descriptionChars: facts.description?.length ?? 0,
  });
  if (!isLoaded(kind)) return null;
  const fields = watchedFields(handler);
  if (fields.length === 0) return null;
  return {
    handler: handler.name,
    ...(listedBy === handler ? {} : { listedBy: listedBy.name }),
    found: fields.filter((field) => hasField(facts, field)),
    missed: fields.filter((field) => !hasField(facts, field)),
    required: handler.requiredFields ?? [],
  };
}

interface RunTally {
  pages: number;
  found: number;
  /** Pages after the run's last hit, which carry the streak into the next run. */
  trailing: number;
  required: boolean;
}

function tallyRun(parses: PageParse[]): Map<string, Map<ParsedField, RunTally>> {
  const byHandler = new Map<string, Map<ParsedField, RunTally>>();
  for (const parse of parses) {
    const key = healthKeyOf(parse.handler, parse.listedBy);
    const fields = byHandler.get(key) ?? new Map<ParsedField, RunTally>();
    byHandler.set(key, fields);
    for (const field of [...parse.found, ...parse.missed]) {
      const tally = fields.get(field) ?? { pages: 0, found: 0, trailing: 0, required: false };
      const isFound = parse.found.includes(field);
      fields.set(field, {
        pages: tally.pages + 1,
        found: tally.found + Number(isFound),
        trailing: isFound ? 0 : tally.trailing + 1,
        required: parse.required.includes(field),
      });
    }
  }
  return byHandler;
}

// The hit rate follows the board's present mix of postings: past this many pages, older ones weigh less.
const MAX_HISTORY_PAGES = 500;

function foldRun(prev: FieldHealth | undefined, run: RunTally, now: string): FieldHealth {
  // The handler's declaration as of this run, so dropping a field from it takes effect.
  const { required: _declared, ...f } = prev ?? { pages: 0, found: 0, missed: 0, missedRuns: 0 };
  const required = run.required ? { required: true } : {};
  if (run.found === 0) {
    return {
      ...f,
      ...required,
      missed: f.missed + run.pages,
      missedRuns: f.missedRuns + 1,
      missedSince: f.missed > 0 ? f.missedSince : now,
    };
  }
  // The streak a hit broke joins the history, so the hit rate counts its misses.
  const pages = f.pages + f.missed + run.pages - run.trailing;
  const scale = Math.min(1, MAX_HISTORY_PAGES / pages);
  return {
    ...required,
    pages: Math.round(pages * scale),
    found: Math.round((f.found + run.found) * scale),
    missed: run.trailing,
    missedRuns: run.trailing > 0 ? 1 : 0,
    missedSince: run.trailing > 0 ? now : undefined,
    lastFoundAt: now,
  };
}

/** A field whose verdict one run changed: newly drifted, or parsed again after drifting. */
export type DriftChange =
  | { kind: 'flagged'; handler: string; field: ParsedField; after: FieldHealth }
  | { kind: 'cleared'; handler: string; field: ParsedField };

function driftChange(
  handler: string,
  field: ParsedField,
  before: FieldHealth | undefined,
  after: FieldHealth,
): DriftChange[] {
  const wasDrifted = before !== undefined && isDrifted(before);
  if (isDrifted(after) && !wasDrifted) return [{ kind: 'flagged', handler, field, after }];
  if (wasDrifted && !isDrifted(after)) return [{ kind: 'cleared', handler, field }];
  return [];
}

function logChange(change: DriftChange): void {
  if (change.kind === 'cleared') {
    fmt.handlerDriftCleared.log({ handler: change.handler, field: change.field });
    return;
  }
  const { handler, field, after } = change;
  fmt.handlerDriftFlagged.log({
    handler,
    field,
    missed: after.missed,
    missedRuns: after.missedRuns,
    hitRate: hitRateOf(after),
  });
}

/** The records `watched` still vouches for: registered handlers, and only the fields each watches. */
function pruneRecords(
  state: HandlerHealthState,
  watched: ReadonlyMap<string, readonly ParsedField[]>,
): HandlerHealthState {
  return Object.fromEntries(
    Object.entries(state)
      .filter(([key]) => handlersOfKey(key).every((handler) => watched.has(handler)))
      .map(([key, fields]) => {
        const kept = watched.get(handlersOfKey(key)[0]) ?? [];
        return [key, Object.fromEntries(kept.flatMap((f) => (fields[f] ? [[f, fields[f]]] : [])))];
      }),
  );
}

/** One run folded into the miss streaks, keeping only the handlers and fields in `watched`. */
export function foldParses(
  prev: HandlerHealthState,
  parses: PageParse[],
  watched: ReadonlyMap<string, readonly ParsedField[]>,
  now: Date,
): { state: HandlerHealthState; changes: DriftChange[] } {
  const at = now.toISOString();
  const state = pruneRecords(prev, watched);
  const changes: DriftChange[] = [];
  for (const [handler, fields] of tallyRun(parses)) {
    const health = { ...state[handler] };
    for (const [field, run] of fields) {
      const after = foldRun(health[field], run, at);
      changes.push(...driftChange(handler, field, health[field], after));
      health[field] = after;
    }
    state[handler] = health;
  }
  return { state, changes };
}

/** Fold one run's page parses into the stored streaks and log each field that drifted or recovered. */
export function recordParses(
  parses: PageParse[],
  watched: ReadonlyMap<string, readonly ParsedField[]>,
  now = new Date(),
): HandlerHealthState {
  const { state, changes } = foldParses(loadHandlerHealth(), parses, watched, now);
  changes.forEach(logChange);
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(handlerHealthPath(), JSON.stringify(state, null, 2));
  return state;
}
