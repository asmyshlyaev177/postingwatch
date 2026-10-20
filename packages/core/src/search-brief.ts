import { jsonrepair } from 'jsonrepair';
import { z } from 'zod';
import {
  DEFAULT_AREAS,
  isAreaLabel,
  normalizeAreaLabel,
  OTHER_AREA,
  parseAreaLines,
} from './area-lines.js';
import { SITE_SCOPES, type SiteScope } from './job-site-catalog.js';
import { isSkippedSiteLine } from './job-site-lines.js';
import { supportedLanguages } from './language.js';
import { countryNameOf } from './location/gazetteer.js';
import { resolveRegion } from './location/regions.js';
import { AnswerCutError, askModel } from './llm.js';
import { toSearchMatch } from './search-match.js';
import { searchDraft, type SearchDraft } from './settings-schema.js';
import { WORK_TYPES } from './work-types.js';

// The setup wizard's one call: a description of the search in, the filter settings out.
// The merged prompt itself is generic and stays as shipped; what it reads comes from here.

/** Lenient: a missing or misshapen field is defaulted rather than failing the whole answer. */
const strings = z.array(z.coerce.string()).catch([]);
const searchPart = z.object({
  searchKeywords: strings,
  searchMatch: z.string().catch('any'),
  keywords: strings,
  stopWords: strings,
  siteScope: z.string().catch('any'),
});
const areasPart = z.object({
  areas: z.array(z.object({ label: z.coerce.string(), definition: z.coerce.string() })).catch([]),
  relevantAreas: strings,
});
const placePart = z.object({
  workTypes: strings,
  allowedLocations: strings,
  excludedLocations: strings,
  languages: strings,
  minMonthlySalaryUsd: z.coerce.number().nonnegative().catch(0),
});
const modelAnswer = searchPart.merge(areasPart).merge(placePart);
type ModelAnswer = z.infer<typeof modelAnswer>;

const SEARCH_KEYWORDS_MAX = 3;

// No monthly floor is this high; the model sometimes echoes the yearly figure it was given.
const YEARLY_FLOOR_USD = 30_000;
// The settings schema's ceiling; a figure past it is a unit mistake, not a floor.
const SALARY_MAX_USD = 10_000_000;

// Each part is a few hundred tokens, but the cap counts a reasoning model's thinking too:
// at 2000, glm-5.3-flashx spent 1467 on it and the answer was cut mid-areas (2026-10-09).
const DRAFT_MAX_TOKENS = 8000;

const UNUSABLE_ANSWER = 'The model did not answer with settings; try again.';

const exampleAreas = DEFAULT_AREAS.split('\n')
  .filter((line) => !isSkippedSiteLine(line))
  .join('\n');

const PREAMBLE = `You turn a person's description of the job they are looking for into part of the filter settings of a job-board monitor. Answer with ONE JSON object and nothing else, exactly this shape:`;

const SEARCH_PROMPT = `${PREAMBLE}
{"searchKeywords": ["<1 to 3 job titles boards are searched for>"],
 "searchMatch": "any"|"all",
 "keywords": ["<skills, technologies and role words a matching posting mentions>"],
 "stopWords": ["<words in a title that mean the posting is not for this person>"],
 "siteScope": "any"|"software"|"web-frontend"}

Rules per field:
- searchKeywords: 1 to 3 job titles, spelled out as postings spell them, the most common first ("Frontend", "Backend Engineer", "Account Executive"); a title word every variant shares beats a whole title ("Firmware" finds Firmware Engineer and Firmware Developer). Each entry must find postings the others miss: never a title with its own abbreviation (Site Reliability Engineer and SRE), never two of one family (Frontend Developer and Frontend Engineer). For an engineering specialty, one entry is the plain title most employers post ("Software Engineer"). Every board is searched for each of them, so no skills or technologies here: those go in keywords.
- searchMatch: "any" when each entry of searchKeywords is a title on its own and a posting needs only one of them; "all" when the entries are words that must appear together in one title ("Senior" and "Firmware"). Prefer "any".
- keywords: 8 to 25 entries, each counted as a whole word. First the role's own title words in every spelling postings use (analyst; front end, front-end, frontend, ui engineer; full stack, fullstack; technical writer, documentation writer; cloud engineer): employers' own boards keep a posting only when its title holds a keyword or a search title. Then the named technologies, tools and methods that set this person's field apart from its neighbours, with the common spellings of each as separate entries (react, react.js, reactjs; kubernetes, k8s; golang; grpc; kafka), and the words of an industry they limit themselves to (fintech, payments). One keyword lets a whole posting through, so a category word that a posting in a neighbouring field would also hold is never a keyword: api, rest, backend, frontend, ui, database, systems, distributed, performance, scalability, architecture, testing, linux, cloud, aws, docker, git, python, sql, code review, mobile, security, data, team, senior, software, sales, platform, documentation, onboarding, saas, b2b. A one-letter language is written as its longer form (embedded c, c programming, r language, golang). Never a skill they only read or dabble in, and never an employment term (contract, freelance, remote).
- stopWords: as few as possible, each a whole word or exact phrase that rules a title out: seniority levels the person did not ask for (intern, junior for a senior; Werkstudent, Praktikum, Thesis in the other languages they listed, and the student words of their own market), and a stack they refuse outright with each spelling (php, laravel). An unwanted role or kind of work is NOT a stop word: the role areas sort it, and its words sit in wanted titles too (Account Manager in "Customer Success Account Manager", Support in "Customer Support & Success Manager", Content in "Technical Content Writer", Windows in "DevOps Engineer (Linux/Windows)", Finance in "Finance Data Analyst", Commission in "Account Executive (Base + Commission)"). The one exception is a complete title no wanted posting carries ("Sales Development Representative", "Scrum Master"). Never a seniority the person would take (Staff, Principal for a senior), never a kind of employer (agency, staffing), never a technology they have some experience with.
- siteScope: "web-frontend" for frontend or full-stack web roles, "software" for any other software engineering, data, devops or QA role, "any" for everything else.`;

const AREAS_PROMPT = `${PREAMBLE}
{"areas": [{"label": "<short label>", "definition": "<what belongs under it>"}, ...],
 "relevantAreas": ["<labels of the areas the person wants>"]}

Rules:
- areas: the kinds of role the monitor sorts a posting into, 6 to 12 entries, each a kind of role in THIS person's field, never an industry or a product: an industry they limit themselves to (fintech, games) is not an area. A kind of employer is a line only where it changes the work itself (agency recruiting: client accounts and placement fees), never where the work is the same (an agency posting a React job). The first that fits wins. A wanted area goes before every neighbour its postings overlap (frontend before fullstack and mobile, fullstack before backend); only a kind the person said to avoid outright goes before it, on a line of its own (AUTOSAR, Windows desktop, free-to-play mobile), as does a neighbouring role that uses the wanted tools but delivers something else (Design Systems Engineer before a design-systems designer). Give the wanted ones precise definitions: which title words, which tools only where they settle a borderline case, what decides it. The edge between a wanted area and an unwanted neighbour belongs to the wanted one: its definition takes in the mixed and evenly split roles there (fullstack: a browser UI with a server in another language when the UI is at least half the work), and the neighbour keeps only roles mostly its own (backend: the server most of the work), unless the person ruled that mix out. A definition describes the work only, never the person, their seniority, place or pay. A label is one or two lowercase words, never "${OTHER_AREA}", which is kept for what fits none. Rewrite the example below for this field rather than copying it, keeping a line only when that kind is a real neighbour of the role described. The areas for a frontend web developer:
${exampleAreas}
- relevantAreas: labels from areas, the kinds the person wants, plus a neighbouring kind most of whose postings they would do (fullstack for a React developer) unless they ruled it out.`;

const PLACE_PROMPT = `${PREAMBLE}
{"workTypes": ["remote"|"hybrid"|"on-site", ...],
 "allowedLocations": ["<places the person can work from>"],
 "excludedLocations": ["<countries the person says to avoid>"],
 "languages": ["<spoken languages the person can work in, named in English>"],
 "minMonthlySalaryUsd": <number, 0 when none is stated>}

Rules per field:
- workTypes: what the person accepts; all three when they did not say.
- allowedLocations: one place per entry, never "City, Country" in one entry: the city they live in or can commute to ("Munich"), each nearby town they name, and the country they live in. A country or region they would MOVE to is listed too, a region as its countries one per entry ("will relocate anywhere in the EU" lists them). A region they merely accept remote work in adds nothing: "remote in Europe" from Lisbon is Lisbon and Portugal, since a posting open to Europe already covers Portugal, and listing more countries only admits hybrid jobs in cities they cannot reach. The employer's country is not a place: "remote for a US or EU company" adds nothing. Never a remote scope such as "Remote - Canada", and never a place inferred from their language. Empty when they want remote work only and named no place.
- excludedLocations: only countries or regions the person names as places to avoid ("nothing US-only" is United States), each a plain place name, never a phrase such as "outside the EU"; else empty. Where they can work is not an exclusion.
- languages: the languages they say they can work in, plus the main language of the city they live in when they accept hybrid or on-site work there (postings there are written in it); never a language inferred otherwise. Include English unless they say otherwise.
- minMonthlySalaryUsd: a monthly figure in USD; convert a yearly, daily (× 21) or hourly (× 160) figure, and other currencies at a rough rate. A figure with no currency named is in the currency of the country they live in (85,000 a year in Munich is EUR). For pay given as OTE or on-target earnings, use the base: the base they state, else half the OTE, because postings mostly state the base. 0 when none is stated.`;

/** The three asks a draft is made of, each answering its own fields of the settings. */
export const SEARCH_BRIEF_PROMPTS = {
  search: SEARCH_PROMPT,
  areas: AREAS_PROMPT,
  place: PLACE_PROMPT,
} as const;

const clean = (values: string[]): string[] => values.map((v) => v.trim()).filter(Boolean);

/** Whether a normalised label can be a line's own: the prompt carries it, and a colon would split it. */
const isUsableLabel = (label: string): boolean =>
  label.length > 0 && label !== OTHER_AREA && !label.includes(':') && isAreaLabel(label);

/** `label: definition` lines, labels normalised and definitions on one line; "other", a duplicate,
 *  a half-empty entry or a label the prompt cannot carry is dropped. */
function toAreaLines(areas: ModelAnswer['areas']): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const { label, definition } of areas) {
    const normalized = normalizeAreaLabel(label);
    const text = definition.replace(/\s+/g, ' ').trim();
    if (!text || !isUsableLabel(normalized) || seen.has(normalized)) continue;
    seen.add(normalized);
    lines.push(`${normalized}: ${text}`);
  }
  return lines.join('\n');
}

// Nearly every board is in English; a draft with no language would turn the language checks off.
const DEFAULT_LANGUAGE = 'English';

/** The detector's own spelling of each language the model named, one it cannot detect dropped;
 *  English when none is left. */
function toKnownLanguages(names: string[]): string[] {
  const byLower = new Map(supportedLanguages().map((name) => [name.toLowerCase(), name]));
  const known = [...new Set(names.flatMap((name) => byLower.get(name.trim().toLowerCase()) ?? []))];
  return known.length > 0 ? known : [DEFAULT_LANGUAGE];
}

// "Munich, Germany" as one entry matches neither Munich nor Germany at the gates: the city and
// the country are allowed as their own entries. A region is the countries it names.
function toAllowedPlaces(entries: string[]): string[] {
  const places = clean(entries).flatMap((entry) => {
    const region = resolveRegion(entry);
    if (region) return [...region.countries].flatMap((code) => countryNameOf(code) ?? []);
    return entry.split(',').map((part) => part.replace(/^remote\s*[-–:]?\s*(in\s+)?/i, '').trim());
  });
  return [...new Set(places.filter(Boolean))];
}

const compact = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Stop words that only repeat an unwanted area ("marketing" beside a marketing area): the area
 *  sorts those postings, while the word also sits in wanted titles ("Product Designer, Marketing"). */
function toStopWords(stopWords: string[], areaLines: string, relevantAreas: string[]): string[] {
  const unwanted = parseAreaLines(areaLines)
    .map((a) => compact(a.label))
    .filter((label) => label.length >= 3 && !relevantAreas.map(compact).includes(label));
  return clean(stopWords).filter((word) => {
    const w = compact(word);
    return !unwanted.some((label) => w.includes(label) || label.includes(w));
  });
}

// "outside the US" names no country the resolver can match, so it is dropped rather than stored.
const isPlainPlace = (place: string): boolean =>
  !/\b(outside|except|excluding|non|not|anywhere)\b/i.test(place);

const toMonthlyUsd = (amount: number): number =>
  Math.min(SALARY_MAX_USD, Math.round(amount >= YEARLY_FLOOR_USD ? amount / 12 : amount));

const toSiteScope = (value: string): SiteScope =>
  SITE_SCOPES.find((scope) => scope === value.trim().toLowerCase()) ?? 'any';

/** The search keywords, or the first wanted area when the model named none: a board needs a term. */
function toSearchKeywords(answer: ModelAnswer, relevantAreas: string[]): string[] {
  const named = clean(answer.searchKeywords).slice(0, SEARCH_KEYWORDS_MAX);
  if (named.length > 0) return named;
  const [first] = relevantAreas;
  if (!first)
    throw new Error('The model named no search keyword; describe the role in a few more words.');
  return [first.charAt(0).toUpperCase() + first.slice(1)];
}

export function toSearchDraft(answer: ModelAnswer): SearchDraft {
  const areas = toAreaLines(answer.areas);
  const labels = parseAreaLines(areas).map((a) => a.label);
  const relevantAreas = [
    ...new Set(answer.relevantAreas.map(normalizeAreaLabel).filter((l) => labels.includes(l))),
  ];
  // No wanted area turns the relevance gate off, or drops everything: neither is what was asked.
  if (relevantAreas.length === 0)
    throw new Error('The model named no wanted area; describe the role in a few more words.');
  const workTypes = WORK_TYPES.filter((type) =>
    answer.workTypes.some((t) => t.trim().toLowerCase() === type),
  );
  const draft = searchDraft.safeParse({
    googleSearchKeywords: toSearchKeywords(answer, relevantAreas),
    googleSearchMatch: toSearchMatch(answer.searchMatch),
    keywords: clean(answer.keywords),
    stopWords: toStopWords(answer.stopWords, areas, relevantAreas),
    areas,
    relevantAreas,
    workTypes,
    allowedLocations: toAllowedPlaces(answer.allowedLocations),
    excludedLocations: clean(answer.excludedLocations).filter(isPlainPlace),
    allowedLanguages: toKnownLanguages(answer.languages),
    minMonthlySalaryUsd: toMonthlyUsd(answer.minMonthlySalaryUsd),
    siteScope: toSiteScope(answer.siteScope),
  });
  // Every field above was made valid; what is left is a zod issue list no reader should see.
  if (!draft.success) throw new Error(UNUSABLE_ANSWER);
  return draft.data;
}

/** One part of the draft as the model answered it, as an object; a wrapper sentence or fence is
 *  cut away, and a cut answer is asked once more with twice the room. */
async function askPart(
  prompt: string,
  brief: string,
  maxTokens = DRAFT_MAX_TOKENS,
): Promise<unknown> {
  let raw: string;
  try {
    raw = await askModel(prompt, brief, { maxTokens });
  } catch (err) {
    // A reasoning model's thinking varies run to run: 5 of 34 drafts ran past 8000 (2026-10-09).
    if (err instanceof AnswerCutError && maxTokens === DRAFT_MAX_TOKENS) {
      return askPart(prompt, brief, maxTokens * 2);
    }
    if (err instanceof AnswerCutError) {
      throw new Error('The model ran long twice; try again.', { cause: err });
    }
    throw err;
  }
  return toObject(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
}

/** The JSON object in a part's answer, repaired; anything else is no answer. */
function toObject(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonrepair(text));
  } catch (err) {
    throw new Error(UNUSABLE_ANSWER, { cause: err });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(UNUSABLE_ANSWER);
  }
  return parsed as Record<string, unknown>;
}

/** Three asks of the configured model at once, one per group of fields, since one prompt for all
 *  made the model reason past any cap; throws with the provider's message or why an answer was unusable. */
export async function draftSearchSettings(brief: string): Promise<SearchDraft> {
  const parts = await Promise.all(
    Object.values(SEARCH_BRIEF_PROMPTS).map((prompt) => askPart(prompt, brief)),
  );
  const answer = modelAnswer.safeParse(Object.assign({}, ...parts));
  if (!answer.success) throw new Error(UNUSABLE_ANSWER);
  return toSearchDraft(answer.data);
}
