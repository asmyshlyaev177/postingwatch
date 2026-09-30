#!/usr/bin/env tsx
/**
 * Narrows data/workday-tenants.json to employers worth watching: they post
 * frontend/fullstack work AND at least one of those postings is either
 * internationally remote or offers relocation / visa sponsorship.
 *
 *   pnpm tsx scripts/filter-workday.ts [--query "react typescript" ...]
 *                                      [--sample N] [--limit N] [--emit-sites FILE]
 *
 * Two stages, both against the same unauthenticated CXS API the handler uses:
 *
 * 1. POST .../jobs with a multi-word `searchText`. Workday full-texts the
 *    description and ANDs the terms — "visa"=72 and "sponsorship"=1 give
 *    "visa sponsorship"=0 on NVIDIA — so a conjunction is what separates a
 *    real match from a coincidence. Single-term probes do not: "react" alone
 *    returns 9,217 of CVS's 19,546 openings, led by Pharmacy Technician, and
 *    "front-end" returns 1,086 Dollar Tree store roles (a retail checkout IS
 *    the front end). "react typescript" returns 4, 1 and 0 respectively.
 *
 * 2. GET .../jobs<externalPath> for the matches, which returns the posting as
 *    JSON — description, `location`, `additionalLocations`, `country`. The
 *    list response cannot answer this: it collapses locations to "6 Locations"
 *    and carries no description at all, and a doc-level AND of "react remote"
 *    only proves both words appear somewhere in the same posting.
 *
 * Facets were the other candidate and do not work: they are configured per
 * tenant. NVIDIA exposes locationHierarchy2 "Location Type" [Office/Remote],
 * but Watts Water calls it `remoteType`, Motorola `locationCountry`, and Baker
 * Tilly publishes neither.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isMainModule } from './is-main-module.js';

const IN = path.join(import.meta.dirname, '../data/workday-tenants.json');
const OUT = path.join(import.meta.dirname, '../data/workday-frontend.json');
const CONCURRENCY = 8;
const LIST_PAGE = 20;
const DEFAULT_QUERIES = ['react typescript', 'react javascript', 'frontend typescript'];
const DEFAULT_SAMPLE = 8;

const REMOTE = /\b(remote|work from home|wfh|anywhere|virtual|home[- ]?based|telecommut\w*)\b/i;
// A denial reads either way round: "no relocation assistance" before the match,
// "Relocation Assistance Provided: No" / "Relocation Assistance: N/A" /
// "Relocation support is not offered" after it. Missing the second shape kept
// three tenants whose every hit was an explicit refusal.
const DENIED_BEFORE = /\b(no|not|without|ineligible|unable to)\b[^.]{0,60}$/i;
const DENIED_AFTER = /\b(no|not|n\/?a|none|unavailable|ineligible)\b/i;
// The clause the denial can live in: up to the next comma, so "is available,
// but no sponsorship" does not read as a refusal of the thing that IS offered.
const CLAUSE_AFTER = /^[^,;.]{0,40}/;
const RELOCATION =
  /relocation\s+(assistance|package|support|benefits?|allowance)|will\s+relocate|relocation\s+is\s+(available|offered|provided)/i;
// A bare "work permit" is the inverse claim — "must own a valid work permit to
// legally work in Portugal" is a closed door, and it was what kept Accenture.
// Every branch here needs the employer to be the one doing something.
const SPONSORSHIP =
  /visa\s+sponsor\w*|sponsor\w*\s+(?:a\s+)?(?:work\s+)?visa|sponsorship\s*(?::\s*yes|(?:is\s+)?(?:available|offered|provided))|(?:provide|offer|support|assist\w*\s+with|obtain|arrange)\w*\s+(?:\w+\s+){0,2}?(?:work\s+permit|work\s+visa|immigration)|immigration\s+support|right\s+to\s+work\s+sponsor\w*/i;
// Says the role is remote, which is not the same as saying where from.
const REMOTE_PROSE = /fully\s+remote|remote[- ]first|100%\s+remote|entirely\s+remote/i;
// Says the location is unbounded. "globally distributed teams" is deliberately
// absent: it describes the colleagues, not where the job may be done, and it was
// the only thing keeping a Bengaluru-and-Madrid tenant in the results.
const WORLDWIDE =
  /work\s+from\s+anywhere|anywhere\s+in\s+the\s+world|from\s+any\s+(country|location)|globally\s+remote/i;
// Almost every "work from anywhere" in the wild is a travel perk or a
// within-country policy, not a hiring boundary: "anywhere within the EU for up
// to 20 days", "work from anywhere for up to 8 weeks per year", "remotely from
// any location within their country of employment". Four of the five worldwide
// tenants in the first run were this.
const BOUNDED =
  /\b(?:for\s+)?up\s+to\s+\d+\s*(?:days?|weeks?|months?)|per\s+(?:year|annum)|within\s+(?:the\s+)?(?:their|your|his|her|its)?\s*\w*\s*(?:country|EU|region|state|province)|workation|temporar\w+/i;
// A clearance is a citizenship gate, so its relocation offer is not open to
// everyone — the same structural dead end the 1099 searches were.
const CLEARANCE =
  /security\s+clearance|top\s+secret|ts\/sci|public\s+trust|u\.?s\.?\s+citizen\w*\s+(is\s+)?(required|only)|must\s+be\s+a\s+u\.?s\.?\s+citizen|export\s+control/i;

type Tenant = { host: string; site: string; total?: number };
type Posting = { title?: string; externalPath?: string; locationsText?: string; postedOn?: string };

export type PostingSignals = {
  title: string;
  url: string;
  countries: string[];
  remote: boolean;
  worldwide: boolean;
  relocation: boolean;
  sponsorship: boolean;
  clearance: boolean;
  evidence: string[];
};

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};

const args = (name: string) =>
  process.argv.reduce<string[]>(
    (acc, v, i) => (process.argv[i - 1] === name ? [...acc, v] : acc),
    [],
  );

/**
 * The claim has to survive its own negation and any qualifier that bounds it.
 * Scored per sentence, so a refusal in one cannot mask a real offer in the next.
 */
function affirms(
  text: string,
  pattern: RegExp,
  bounded?: RegExp,
): { hit: boolean; quote?: string } {
  for (const sentence of text.split(/(?<=[.!;])\s+|\n+/)) {
    const match = sentence.match(pattern);
    if (match?.index === undefined) continue;
    if (DENIED_BEFORE.test(sentence.slice(0, match.index))) continue;
    const after = sentence.slice(match.index + match[0].length);
    if (DENIED_AFTER.test(after.match(CLAUSE_AFTER)?.[0] ?? '')) continue;
    if (bounded?.test(sentence)) continue;
    return { hit: true, quote: sentence.trim().slice(0, 200) };
  }
  return { hit: false };
}

const stripTags = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

export function classifyPosting(info: Record<string, unknown>, url: string): PostingSignals {
  const locations = [info.location, ...((info.additionalLocations as string[]) ?? [])]
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim());
  const text = stripTags(typeof info.jobDescription === 'string' ? info.jobDescription : '');

  const worldwide = affirms(text, WORLDWIDE, BOUNDED);
  const relocation = affirms(text, RELOCATION);
  const sponsorship = affirms(text, SPONSORSHIP);
  const clearance = CLEARANCE.test(text);
  const country = (info.country as { descriptor?: string } | undefined)?.descriptor;

  return {
    title: typeof info.title === 'string' ? info.title : '',
    url,
    // A posting names one country, so breadth is a tenant-level roll-up; the
    // location strings still carry the rest ("US, CA, Remote", "Ireland").
    countries: country ? [country] : [],
    remote: locations.some((l) => REMOTE.test(l)) || REMOTE_PROSE.test(text) || worldwide.hit,
    worldwide: worldwide.hit,
    relocation: relocation.hit,
    sponsorship: sponsorship.hit,
    clearance,
    evidence: [worldwide.quote, relocation.quote, sponsorship.quote].filter((q): q is string =>
      Boolean(q),
    ),
  };
}

async function cxsList(t: Tenant, searchText: string): Promise<Posting[]> {
  const tenant = t.host.split('.')[0];
  const res = await fetch(`https://${t.host}/wday/cxs/${tenant}/${t.site}/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ appliedFacets: {}, limit: LIST_PAGE, offset: 0, searchText }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) return [];
  const data: unknown = await res.json();
  const postings = (data as { jobPostings?: unknown })?.jobPostings;
  return Array.isArray(postings) ? (postings as Posting[]) : [];
}

async function cxsDetail(t: Tenant, externalPath: string): Promise<PostingSignals | null> {
  const tenant = t.host.split('.')[0];
  const url = `https://${t.host}/wday/cxs/${tenant}/${t.site}${externalPath}`;
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { jobPostingInfo?: Record<string, unknown> };
    if (!data.jobPostingInfo) return null;
    return classifyPosting(data.jobPostingInfo, `https://${t.host}/en-US/${t.site}${externalPath}`);
  } catch {
    return null;
  }
}

const KEPT_BY = {
  worldwide: 'worldwide',
  multiCountryRemote: 'multi-country-remote',
  relocation: 'relocation',
  sponsorship: 'sponsorship',
} as const;

type Result = Tenant & {
  frontendHits: number;
  clearanceSkipped: number;
  keptBy: string[];
  countries: string[];
  remote: number;
  worldwide: number;
  relocation: number;
  sponsorship: number;
  matches: PostingSignals[];
};

async function inspect(t: Tenant, queries: string[], sample: number): Promise<Result | null> {
  const byPath = new Map<string, Posting>();
  for (const q of queries) {
    try {
      for (const p of await cxsList(t, q)) {
        if (typeof p.externalPath === 'string') byPath.set(p.externalPath, p);
      }
    } catch {
      /* a tenant that times out on one query may still answer the next */
    }
  }
  if (byPath.size === 0) return null;

  const fetched = (
    await Promise.all([...byPath.keys()].slice(0, sample).map((p) => cxsDetail(t, p)))
  ).filter((s): s is PostingSignals => s !== null);
  // A cleared role's relocation offer is open to US citizens only, so it cannot
  // be the evidence that keeps a tenant — but it still counts as a frontend hit.
  const signals = fetched.filter((s) => !s.clearance);
  if (signals.length === 0) return null;

  const countries = [...new Set(signals.flatMap((s) => s.countries))].sort();
  const remote = signals.filter((s) => s.remote);
  const relocation = signals.filter((s) => s.relocation);
  const sponsorship = signals.filter((s) => s.sponsorship);

  // Internationally remote: remote postings that either say so outright or are
  // spread across more than one country. A US-only remote role is neither, and
  // multi-country is the weaker of the two — two country-local remote programs
  // look the same from here — so which test held is recorded, not just that one did.
  const criteria: Array<string | false> = [
    remote.some((s) => s.worldwide) && KEPT_BY.worldwide,
    remote.length > 0 &&
      new Set(remote.flatMap((s) => s.countries)).size > 1 &&
      KEPT_BY.multiCountryRemote,
    relocation.length > 0 && KEPT_BY.relocation,
    sponsorship.length > 0 && KEPT_BY.sponsorship,
  ];
  const keptBy = criteria.filter((v): v is string => v !== false);

  if (keptBy.length === 0) return null;

  return {
    ...t,
    frontendHits: byPath.size,
    clearanceSkipped: fetched.length - signals.length,
    keptBy,
    countries,
    remote: remote.length,
    worldwide: remote.filter((s) => s.worldwide).length,
    relocation: relocation.length,
    sponsorship: sponsorship.length,
    matches: signals.filter((s) => s.remote || s.relocation || s.sponsorship),
  };
}

async function main() {
  const queries = args('--query').length ? args('--query') : DEFAULT_QUERIES;
  const sample = Number(arg('--sample') ?? DEFAULT_SAMPLE);
  const limit = Number(arg('--limit') ?? 0);

  let tenants = JSON.parse(await readFile(IN, 'utf8')) as Tenant[];
  if (limit > 0) tenants = tenants.slice(0, limit);

  const queue = [...tenants];
  const kept: Result[] = [];
  let done = 0;

  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let next = queue.pop(); next; next = queue.pop()) {
        const result = await inspect(next, queries, sample);
        if (result) kept.push(result);
        done++;
        if (done % 10 === 0) {
          process.stderr.write(`\rscanned ${done}/${tenants.length} — ${kept.length} kept`);
        }
      }
    }),
  );
  process.stderr.write(`\rscanned ${done}/${tenants.length} — ${kept.length} kept\n`);

  kept.sort((a, b) => b.frontendHits - a.frontendHits);
  await writeFile(OUT, `${JSON.stringify(kept, null, 2)}\n`);
  console.log(`${kept.length} tenants → ${OUT}`);

  const emit = arg('--emit-sites');
  if (emit) {
    await writeFile(path.resolve(emit), `${formatJobSites(kept)}\n`);
    console.log(`${kept.length} site URLs → ${path.resolve(emit)}`);
  }
}

/** Each tenant's board as a line of Settings → Job sites, ready to paste there. */
export function formatJobSites(tenants: Pick<Tenant, 'host' | 'site'>[]): string {
  return tenants.map((t) => `https://${t.host}/${t.site}`).join('\n');
}

// Guarded so the test can import classifyPosting without launching a 1,376-tenant scan.
if (isMainModule(import.meta.url)) await main();
