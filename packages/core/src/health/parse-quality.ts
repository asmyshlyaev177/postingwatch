/**
 * Detail-parse signals read off the facts every job keeps, so a handler that
 * starts returning the company blurb, or nothing, shows up per site.
 * The bands a broken handler measured against healthy ones are in ./CLAUDE.md.
 */
import { config } from '../config.js';
import { getDb } from '../db.js';

/** Below this a description is unparsed: the classifier reads page text instead. */
export const MIN_PARSED_DESCRIPTION_CHARS = 200;
const MIN_WORD_CHARS = 4;
// Most titles carry these, so finding one in a description proves nothing.
const GENERIC_TITLE_WORDS = new Set([
  'senior',
  'junior',
  'staff',
  'lead',
  'principal',
  'head',
  'engineer',
  'developer',
  'software',
  'manager',
  'remote',
  'hybrid',
  'full',
  'time',
  'role',
  'position',
  'level',
  'entry',
  'contract',
  'freelance',
  'with',
  'the',
  'and',
]);

/**
 * How a stored posting's page read. `status`: vouched for, never parsed.
 * `unloaded`: a wall, shell or not-found page, site health's matter, not the handler's.
 */
export type PageKind = 'status' | 'unloaded' | 'unparsed' | 'parsed';

interface PageShape {
  statusOnly: boolean;
  botBlocked: boolean;
  textChars: number;
  descriptionChars: number;
}

export function pageKindOf(page: PageShape): PageKind {
  if (page.statusOnly) return 'status';
  // Under the classifier's own unhydrated-page floor nothing loaded to parse.
  if (page.botBlocked || page.textChars < config.relevanceMinChars) return 'unloaded';
  return page.descriptionChars < MIN_PARSED_DESCRIPTION_CHARS ? 'unparsed' : 'parsed';
}

export const isLoaded = (kind: PageKind): boolean => kind === 'unparsed' || kind === 'parsed';

export interface JobSignals {
  id: number;
  site: string;
  url: string;
  title: string;
  kind: PageKind;
  titleChars: number;
  descriptionChars: number;
  textChars: number;
  /** Null unless the page parsed and the title has a content word to look for. */
  titleInDescription: boolean | null;
  descriptionHead: string;
}

/** One row of SIGNAL_SELECT: the facts' lengths and flags, never the page text. */
export interface SignalRow {
  id: number;
  site: string;
  url: string;
  title: string | null;
  company: string | null;
  description: string | null;
  textChars: number | null;
  skipClassification: number | null;
  botBlocked: number | null;
}

// The page text is the bulk of a facts blob; a window of thousands of rows
// stays cheap only while SQLite extracts the pieces and the text stays put.
const SIGNAL_SELECT = `
  SELECT id, site, url, title, company,
         json_extract(facts, '$.description') AS description,
         length(json_extract(facts, '$.text')) AS textChars,
         json_extract(facts, '$.skipClassification') AS skipClassification,
         json_extract(facts, '$.botWall') IS NOT NULL AS botBlocked
  FROM jobs`;

/** The title's own words: 4+ letters, not generic, not the company's name. */
export function titleContentWords(title: string, company = ''): string[] {
  const co = company.toLowerCase();
  return title
    .toLowerCase()
    .split(/[^a-z0-9+#]+/)
    .filter((w) => w.length >= MIN_WORD_CHARS && !GENERIC_TITLE_WORDS.has(w) && !co.includes(w));
}

export function jobSignals(row: SignalRow): JobSignals {
  const title = row.title ?? '';
  const description = row.description ?? '';
  const textChars = row.textChars ?? 0;
  const kind = pageKindOf({
    statusOnly: Boolean(row.skipClassification),
    botBlocked: Boolean(row.botBlocked),
    textChars,
    descriptionChars: description.length,
  });
  const words = titleContentWords(title, row.company ?? '');
  const judgeable = kind === 'parsed' && words.length > 0;
  const lc = description.toLowerCase();
  return {
    id: row.id,
    site: row.site,
    url: row.url,
    title,
    kind,
    titleChars: title.length,
    descriptionChars: description.length,
    textChars,
    titleInDescription: judgeable ? words.some((w) => lc.includes(w)) : null,
    descriptionHead: description.slice(0, 60),
  };
}

/** Every posting created since `since` (ms), one site's when given, oldest first. */
export function windowSignals(since: number, site?: string): JobSignals[] {
  const where = site ? 'created_at >= ? AND site = ?' : 'created_at >= ?';
  const params = site ? [since, site] : [since];
  const rows = getDb()
    .prepare(`${SIGNAL_SELECT} WHERE ${where} ORDER BY id`)
    .all(...params) as SignalRow[];
  return rows.map(jobSignals);
}

/** The loaded pages only: what the handler had a chance to parse. */
export const jobParseSignals = (since: number, site?: string): JobSignals[] =>
  windowSignals(since, site).filter((s) => isLoaded(s.kind));

export interface SiteParseQuality {
  site: string;
  /** Every posting stored in the window, then how each page read. */
  total: number;
  statusOnly: number;
  unloaded: number;
  unparsed: number;
  parsed: number;
  /** Parsed descriptions with a title word to look for, and how many lacked it. */
  judged: number;
  titleMissing: number;
  medianTitleChars: number;
  medianDescriptionChars: number;
  /** Median description ÷ page text over loaded pages; a blurb sits far under the site's usual. */
  medianDescriptionRatio: number;
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const countKind = (rows: JobSignals[], kind: PageKind): number =>
  rows.filter((r) => r.kind === kind).length;

export function siteQuality(site: string, rows: JobSignals[]): SiteParseQuality {
  const loaded = rows.filter((r) => isLoaded(r.kind));
  const withText = loaded.filter((r) => r.textChars > 0);
  const judged = rows.filter((r) => r.titleInDescription !== null);
  return {
    site,
    total: rows.length,
    statusOnly: countKind(rows, 'status'),
    unloaded: countKind(rows, 'unloaded'),
    unparsed: countKind(rows, 'unparsed'),
    parsed: countKind(rows, 'parsed'),
    judged: judged.length,
    titleMissing: judged.filter((r) => r.titleInDescription === false).length,
    medianTitleChars: median(loaded.map((r) => r.titleChars)),
    medianDescriptionChars: median(loaded.map((r) => r.descriptionChars)),
    medianDescriptionRatio: median(withText.map((r) => r.descriptionChars / r.textChars)),
  };
}

export function groupBySite(signals: JobSignals[]): Map<string, JobSignals[]> {
  const bySite = new Map<string, JobSignals[]>();
  for (const s of signals) {
    const rows = bySite.get(s.site);
    if (rows) rows.push(s);
    else bySite.set(s.site, [s]);
  }
  return bySite;
}

/** Per-site aggregate of `signals`, most postings first. */
export function siteParseQuality(signals: JobSignals[]): SiteParseQuality[] {
  return [...groupBySite(signals)]
    .map(([site, rows]) => siteQuality(site, rows))
    .sort((a, b) => b.total - a.total);
}
