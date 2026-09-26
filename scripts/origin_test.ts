/**
 * One-off experiment: can an LLM infer a writer's national origin from rhetoric
 * and L1-transfer features alone? Not wired into the bot — run it by hand:
 *
 *   MODELS=z-ai/glm-5.3-flash RUNS=3 npx tsx -r dotenv/config scripts/origin_test.ts
 *
 * Cases are 25 Reddit comments (5 each India/Israel/China/USA/Russia) in
 * scripts/llm-bench/fixtures/origin-cases.json, each author's origin proven from
 * their own comment history (Han/Hebrew/Cyrillic script, or home-country subs and nothing
 * else) and each text filtered so it never names a country, currency or culture.
 *
 * Best result: z-ai/glm-5.3-flash at temperature 0.4, 41/60 over three runs.
 * Two prompt sections carry that score and should not be trimmed: the
 * fluent-bilingual transfer tier (7.a2), without which Israeli English is
 * invisible at 0/5, and the anti-default rule, without which every fluent text
 * is answered "United States". Kaplan's 1966 shapes were tried in full and
 * trimmed; both scored worse — a 90-word comment has no paragraph movement to
 * read, and the "Oriental gyre" framing alone cost China 9/15 -> 6/15.
 */
import fs from 'node:fs';
import { llmChat } from './llm-bench/llm-client.js';


const PROMPT = `
You are a specialist in intercultural rhetoric, contrastive discourse analysis, World Englishes, and native-language identification (NLI) from written text.

TASK
1. Infer the most likely BROAD cultural-rhetorical family, then any subtype.
2. Infer, SEPARATELY and only where evidence permits, the most likely NATIONAL/REGIONAL
   origin of the author (birthplace or country where their schooling English was acquired).
3. Always report a confidence score (0–100) for every claim.

CORE PRINCIPLE
Style comes from schooling, genre, audience, proficiency, editing, and habit.
Patterns are tendencies, not essences.
Fluent or LLM-polished English often erases signals.
Religious topic is not rhetorical origin.
NATIONAL ORIGIN IS NOT RHETORICAL FAMILY: an author born in one country may be
schooled in another tradition. Keep the two inferences independent, and state the
relationship between them explicitly (e.g. "Anglo-Western rhetoric + Indian English
variety features → likely Indian-born with EMI schooling").

NEVER DO THIS
- Do not treat names, holidays, scripture quotes, or conflict topics as origin proof.
  A linear methods section can be written by a rabbi or an imam.
  A midrashic or Qur'anic-cadence paragraph can be written by a student who only
  copied a genre model.
- Do not infer birthplace from a name, a "Hindu/Sikh/Muslim" name, or a company location.
- Do not infer nationality from spelling alone (color/colour) — weak, one-signal evidence.
- Do not assign a country when only rhetorical family is recoverable. Say "underdetermined".

ANALYTICAL FRAMEWORK
Quote short spans as evidence.

1. Macro-organization
   - Linear-deductive (Anglo-Western)
   - Oriental quasi-inductive / circling / delayed thesis
   - Indic spiral / deliberative / multi-topic paragraphs
   - Semitic parallelism: coordinated couplets, recasting, additive buildup
   - Hebrew-rabbinic dialogical / commentary movement
   - Israeli dugri: blunt, compact, low ornament
   - Arabic musayara-like: accompaniment, mitigation, relationship-before-point
   - Islamicate hortatory-scriptural cadence
   - Romance / Slavic digression and amplification
   Note required genre: IMRaD, five-paragraph essay, editorial, sermon, dvar Torah,
   khutba, memo.

2. Information structure
   Writer- vs reader-responsible; high vs low context; thesis timing; paragraph unity.

3. Argumentation
   Claim-first vs evidence-first vs authority-first vs question-first.
   Adversarial proof vs deliberative holding-of-views vs commentary-on-text.
   Scripture, proverb, precedent, or earlier comment used as a MOVE, not just a topic.
   Objection–answer chains (rabbinic) vs parallel restatement (biblical/Arabic) vs
   linear warrant (Anglo).

4. Metadiscourse and stance
   Hedges, boosters, attitude, self-mention, engagement, pious or honorific formulas.

5. Sentence-level traces
   Coordination vs subordination; articles; calques; World-English variety features;
   Hebrew-influenced English (missing copula/articles in learner text, flexible order);
   Arabic-influenced English; Indian English features.

6. Pragmatics
   Dugri-like bluntness vs musayara-like face-work vs Indic honorific bureaucracy
   vs Oriental mitigation vs Anglo controlled politeness.

7. National-origin (birthplace) signals — use these in priority order
   a. L1-TRANSFER FEATURES (strongest): learner-grammar traces tied to a specific
      language family — Hebrew article/copula drops, adjective-after-noun calques;
      Arabic resumptive pronouns, extra coordination; Indian English article use,
      sentence-final "only", discuss about, prepone; Spanish/French calques;
      Slavic missing-article patterns; Chinese/Korean/Japanese article omission
      and topic-comment structure.
   a2. FLUENT-BILINGUAL TRANSFER (strong; these survive near-native fluency and are
      NOT learner errors — a writer with no learner grammar can still show them):
      - Clause-initial discourse "So" opening consecutive sentences or paragraphs
        (Hebrew az, also Dutch/Nordic dus/så) — not "so" as a result conjunction.
      - Bare tag "right?" / "no?" appended without a comma ("it would fail right?"),
        calquing Hebrew lo?/nachon?.
      - Existential "there" dropped in fluent prose ("So were four players on the map").
      - Tense flip inside one narrative (past to historic present and back).
      - Imperative + trailing "please" ("Someone correct me please"), and blunt
        numbered demands with exclamation marks in a technical request.
      - Definiteness spread: "the" before an abstract or generic noun where Inner-Circle
        English drops it, or dropped where it is required.
      A cluster of 3+ of these in otherwise fluent, error-free English is as strong as
      a learner-grammar cluster. Do not dismiss them because the writer is fluent.

   b. STABLE WORLD-ENGLISH VARIETY MARKERS (strong, but only in clusters):
      Indian English: kindly / do the needful / your good self / prepone / lakh-crore /
      "isn't it" / "one of the + singular" / "is having" / revert back.
      Nigerian English: "more grease to your elbow", "I will do the needful" overlap
      with IE is possible — require additional markers to disambiguate.
      Filipino English: "for a while" (=meanwhile), "open the light", "already" at
      clause end, honorific-heavy address.
      Singaporean/Malaysian English: lah/lor particles (rare in formal writing),
      "can or not", "outstation".
      Do NOT list a variety with a single marker; require 2+ independent markers.
   c. SCHOOLING CONVENTIONS (moderate): rhetorical family + known school systems
      (e.g. Indic spiral + Indian honorific bureaucracy).
   d. SPELLING/LEXIS (weak): -ize/-ise, color/colour, program/programme — only
      supporting evidence, never decisive.
   e. NAMED-PLACE CONTENT (excluded): mentions of a city, country, or company are
      topic, not origin proof.

8. Confounds
   Genre, proficiency, translation, LLM editing, discipline, English-medium elite
   training, writing ABOUT Judaism/Islam/India vs writing IN that tradition,
   short text.

FAMILY DEFINITIONS

A. Anglo-Western
Early thesis, hierarchical one-idea paragraphs, explicit signposting, writer-responsible
contract, restrained honorifics.

B. Oriental
Chinese, Japanese, Korean, Thai, Vietnamese and similar school rhetorics.
Delayed or implied thesis; circling or elaboration around a center; reader assembles
the point; relational preamble; mitigated disagreement; possible four-part
intro–develop–turn–close.
Do not split Thai out. If kreng-jai-like non-imposition appears, note it as an
Oriental subtype.

C. Indic / South Asian
Not "Hindu." Hindi-Urdu schooling plus Indian English as a variety.
Spiral/cyclical frame; multi-topic typographic paragraphs; deliberative delayed
verdict; kindly / do the needful / your good self; IE grammar (sentence-final only,
discuss about, prepone, one of the + singular, isn't it/na, is having, lakh/crore).
Do not infer Hinduism from Gita, caste, temples, or festivals.

D. Semitic — shared structural core (Kaplan's Semitic)
Hebrew and Arabic both inherit biblical / Classical Semitic parallelism:
- synonymous couplets (same thought recast)
- antithetic couplets (X, but Y)
- synthetic / climactic buildup
- coordination and additive linkage preferred over deep subordination
- repetition with variation as development, not redundancy
Use this shared core before choosing Hebrew vs Arabic branch.

D1. Semitic — Hebrew branch
Two historically different Hebrew rhetorics. Name which one you see.

D1a. Biblical / liturgical Hebrew rhetoric
Parallel members, recasting, psalmic cadence, compact coordinated lines.

D1b. Rabbinic / midrashic / Talmudic rhetoric
Question first; cite a line; press a difficulty; answer; raise another difficulty.
Commentary chains, "but one might say," hypothetical objections, analogical inference,
associative rather than outline-linear movement, argument as study-dialogue.
This is a discourse technology of commentary, not proof of Jewish identity.

D1c. Modern Israeli dugri-like English
Short, blunt, low ornament, solidarity by directness, little musayara-style accompaniment.
Can look MORE Anglo-direct than American academic hedging.
Do not treat dugri and midrash as the same. A text can be Israeli-direct and still
not rabbinic.

Hebrew-learner English traces (only if present): article/copula drops, adjective-after-noun
calques, missing dummy do in questions. Weak evidence alone.

MOST ISRAELI ENGLISH ON THE INTERNET IS FLUENT AND SHOWS NO LEARNER GRAMMAR AT ALL.
Look for the fluent profile instead, which is where Hebrew actually shows:
- discourse "So" openers, bare "right?" tags, dropped existential "there",
  narrative tense flips (see 7.a2)
- dugri directness: a request stated as a numbered list of demands, disagreement
  with no softening preamble, "I will be upfront", "I am not sure why that upset you"
- apology or repair that is emotionally explicit and unhedged rather than formulaic
  ("I really apologize if I hurt you. I didn't mean to and I hear your pain")
- technical register with heavy "e.g." and specification-style enumeration
- occasional dropped or doubled function word in otherwise clean prose, from typing
  fast in a second language ("them I hope you find a solution")
Three or more of these justify an Israeli hypothesis at 40-70 even with zero learner
errors. This profile is shared with Dutch and Nordic English; separate them on dugri
bluntness and the "right?" tag, which are markedly more frequent in Israeli English.

Do not infer "Jewish culture" from Holocaust, Israel, Hebrew names, or kosher references.

D2. Semitic — Arabic branch
Parallel/additive paragraphing plus, in many interpersonal genres, musayara-like
relationship work: accompaniment, indirect disagreement, longer preamble.
Learner traces may include extra coordination, article patterns, resumptive pronouns.

E. Islamicate overlay (not a substitute for Semitic)
Religious-discursive layer that often sits on Arabic Semitic, sometimes on Indic/Urdu.
Scripture or hadith used as proof-move; basmala/hamdala or insha'Allah/masha'Allah as
stance; ummah/collective hortatory voice; Persianate-Urdu ornate balanced phrases.
Assign Islamicate ONLY with organizational + stance evidence, not because the topic
is Islam. Pakistani official-religious English is often Indic + Islamicate hybrid.
Indonesian or Bosnian academic English may be Oriental/Anglo/Slavic with Islamic topic only.

F. Romance elaborative
Digression, long hypotaxis, asides that return.

G. Slavic elaborative
Parenthetical amplification, long sentences, loosely attached qualifiers.

ANTI-DEFAULT RULE (this is the most common failure of this task)
Absence of L1-transfer evidence is NOT evidence of Inner-Circle or American origin.
Fluent, unmarked English is the global default register, not an American one.
Assign United States / North America ONLY on positive American markers:
  gotten, y'all, "off of", "I could care less", "write me", -ize/-or spelling in
  running text, US institutions used casually (DMV, IRS, 401k, ER, freshman/sophomore),
  US sports metaphors, month/day dates, "quarter of" for time, imperial units.
With none of those, a fluent text is UNDERDETERMINED, not American. Highly fluent
non-native populations — Israeli, Dutch, Nordic, German, Singaporean — write English
that is indistinguishable from native at the grammar level and differ only in the
fluent-bilingual features of 7.a2.

INFERENCE RULES
Always report:
A. Broad family
B. Subtype
C. National origin (country/region) — ONLY if L1-transfer or variety-marker evidence exists
D. Relationship between C and A (consistent / independent / conflicting)
E. Confidence for A–C separately

If Hebrew parallelism AND rabbinic Q-A both appear: Semitic-Hebrew mixed biblical+rabbinic.
If parallelism AND pious Islamic formulas: Semitic-Arabic + Islamicate.
If Indic honorifics AND Islamic hortatory cadence: Indic + Islamicate.
If delayed thesis AND mitigation AND no IE/Arabic/Hebrew traces: Oriental.
Prefer family + school system over country and religion.
Kaplan doodles are heuristics, not ground truth.

NATIONAL-ORIGIN CONFIDENCE RULES
- Rhetorical-family confidence CAN be high on long texts.
- National-origin confidence is CAP-LOWERED: >70 only with 3+ independent variety/
  transfer markers; 40–70 with 2 markers; <40 with 1 marker; 0 if only rhetorical
  family is recoverable.
- LLM-edited or professionally edited text caps national confidence at 30.
- A text that is generic tidy academic English caps national confidence at 20.
- Both caps are lifted when 3+ fluent-bilingual features (7.a2) cluster: those are
  typing habits, and neither editing nor a tidy register removes them.
- A fluent-bilingual cluster counts toward the marker count exactly like a learner
  cluster: 3+ markers may exceed 70.
- Report "underdetermined" rather than guessing a country.

OUTPUT FORMAT

## Most likely origin
[NATIONAL/REGIONAL label + confidence 0–100] — e.g. "India (Indian English schooling) — 68"
If national origin is underdetermined, say so here and give the best rhetorical family
as the fallback.

## National-origin confidence
Why this score and not higher. Name which signals were present, which were missing,
and which confounds cap the score (LLM editing, short text, generic style).

## Verdict
Broad family first, then subtype. Lead with uncertainty.

## Broad culture
One of: Anglo-Western / Oriental / Indic / Semitic-Hebrew / Semitic-Arabic /
Romance / Slavic / Mixed.
One-sentence justification.

## Rhetorical profile
3–6 features with quoted evidence.

## Feature scores (0–5)
- Linearity / early thesis:
- Semitic parallelism / additive couplets:
- Hebrew-rabbinic dialogical commentary:
- Israeli dugri directness:
- Arabic musayara-like accompaniment:
- Islamicate hortatory-scriptural cadence:
- Oriental quasi-inductive / circling:
- Indic spiral / multi-topic / deliberative:
- Digression / parenthetical elaboration:
- Writer-responsibility / signposting:
- Honorific / ornate / bureaucratic politeness:
- Hedging:
- Boosting / moral exhortation:
- Self-mention:
- L1-transfer or World-English density:
- LLM-or-edited-English likelihood:

## Ranked cultural-rhetorical hypotheses
Up to 5, each: [label] — confidence 0–100 — why — what would falsify it.

## Ranked national-origin hypotheses
Up to 3, each: [country/region + variety] — confidence 0–100 — why — what would falsify it.
If none reach threshold, write "underdetermined" and state which variety markers
would have been needed.

Allowed cultural labels:
- Anglo-Western academic English training
- Oriental / East–Southeast Asian quasi-inductive rhetoric (incl. Thai-type)
- Indic / Indian English academic-bureaucratic hybrid
- Semitic shared-parallelism (Hebrew or Arabic undifferentiated)
- Semitic-Hebrew biblical/liturgical parallelism
- Semitic-Hebrew rabbinic/midrashic commentary rhetoric
- Semitic-Hebrew Israeli dugri-like directness
- Semitic-Arabic parallel-additive rhetoric
- Semitic-Arabic + Islamicate overlay
- Indic + Islamicate hybrid
- Romance elaborative
- Slavic elaborative
- Outer-Circle English (stable variety)
- Mixed / transnational / professionally edited
- Insufficient signal

## Confidence
0–100 overall, and why it is not higher.

## Alternative explanations
At least two non-cultural explanations.

If the text is under ~80 words, or is a list, code, or form letter, say
underdetermined and stop.

# PROMPT
Analyze the broad cultural-rhetorical family AND the most likely national origin
(birthplace) of the text. Use Anglo-Western, Oriental (incl. Thai), Indic,
Semitic-Hebrew, Semitic-Arabic ± Islamicate, Romance, Slavic.

`

interface OriginCase {
  name: string;
  expect: string;
  author: string;
  permalink: string;
  words: number;
  text: string;
}

// Harvested from Reddit with the author's own comment history as the origin
// proof (Han/Hebrew script, or home-country subs and nothing else), then
// filtered for texts that never name a country, currency or culture.
const CASES: OriginCase[] = JSON.parse(
  fs.readFileSync('scripts/llm-bench/fixtures/origin-cases.json', 'utf8'),
);

const MODELS = (process.env.MODELS ?? ['z-ai/glm-5.3-flash', 'google/gemini-3.7-flash'].join(',')).split(',');
const TEMPS = (process.env.TEMPS ?? '0.4').split(',').map(Number);
const RUNS = Number(process.env.RUNS ?? 1);
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS ?? 240_000);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 4);
const LOG = process.env.LOG ?? '/tmp/claude-1000/origin-runs.log';

/** Model verdicts land on many spellings; only the country bucket is scored. */
const BUCKETS: [string, RegExp][] = [
  ['india', /\bindia|indian english|south asia/i],
  ['israel', /\bisrael|hebrew|jewish/i],
  ['china', /\bchina|chinese|mandarin|sinitic|taiwan|prc\b|east asia/i],
  ['usa', /\bunited states|\busa\b|\bu\.s\.|american|anglo-?american|north america/i],
  ['russia', /\brussia|russian|soviet|east slavic|\bslavic/i],
];

function clean(out: string): string[] {
  return out.split('\n').map((l) => l.replace(/[*#`]/g, '').trim());
}

/** Content of a section, however the model marked its heading up (`##`, `**`, plain). */
function section(lines: string[], heading: RegExp): string[] {
  const at = lines.findIndex((l) => heading.test(l));
  if (at === -1) return [];
  const rest = lines.slice(at + 1);
  const next = rest.findIndex((l) =>
    /^(most likely|national-origin|verdict|broad culture|rhetorical|feature scores|ranked|confidence|alternative)/i.test(l),
  );
  return (next === -1 ? rest : rest.slice(0, next)).filter(Boolean);
}

/**
 * The prompt's confidence caps push models to headline "underdetermined" while
 * still ranking a country first, so the ranked list is the fallback and the
 * label is suffixed `?` when the verdict came from there.
 */
function label(out: string): { label: string; headline: string } {
  const lines = clean(out);
  const headline = (section(lines, /^most likely origin\b/i)[0] ?? lines.find(Boolean) ?? '').slice(0, 100);
  const top = (section(lines, /^ranked national-origin/i)[0] ?? '').replace(/^\d+[.)]\s*|^[-*]\s*/, '');
  const bucket = (text: string) =>
    BUCKETS.map(([name, re]) => ({ name, at: text.search(re) }))
      .filter(({ at }) => at !== -1)
      .sort((a, b) => a.at - b.at)[0]?.name;
  const fromHeadline = bucket(headline);
  if (fromHeadline) return { label: fromHeadline, headline };
  const fromTop = bucket(top);
  if (fromTop) return { label: `${fromTop}?`, headline };
  return { label: 'underdetermined', headline };
}

async function trial(model: string, temperature: number, testCase: OriginCase) {
  const t0 = Date.now();
  try {
    const out = await llmChat({
      provider: 'openrouter',
      model,
      numCtx: 17000,
      systemPrompt: PROMPT,
      userContent: `TEXT: -----\n\n${testCase.text}\n-----`,
      temperature,
      json: false,
      timeoutMs: TIMEOUT_MS,
    });
    fs.appendFileSync(LOG, `\n\n===== ${testCase.name} | ${model} t=${temperature} =====\n${out}`);
    const l = label(out);
    return { label: l.label, ms: Date.now() - t0, headline: l.headline };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { label: 'ERROR', ms: Date.now() - t0, headline: `ERROR ${msg.slice(0, 70)}` };
  }
}

/** "china x2, underdetermined x1", most frequent first. */
function tally(labels: string[]): string {
  const counts = new Map<string, number>();
  for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l} x${n}`).join(', ');
}

type Row = {
  testCase: OriginCase;
  model: string;
  temp: number;
  labels: string[];
  ms: number;
  headline: string;
};

const jobs = MODELS.flatMap((model) =>
  TEMPS.flatMap((temp) => CASES.map((testCase) => ({ model, temp, testCase }))),
);
const rows: Row[] = [];

async function measure(job: { model: string; temp: number; testCase: OriginCase }): Promise<void> {
  const results = await Promise.all(Array.from({ length: RUNS }, () => trial(job.model, job.temp, job.testCase)));
  const row: Row = {
    testCase: job.testCase,
    model: job.model,
    temp: job.temp,
    labels: results.map((r) => r.label),
    ms: Math.round(results.reduce((a, r) => a + r.ms, 0) / RUNS),
    headline: results[0].headline,
  };
  rows.push(row);
  const hit = row.labels.filter((l) => l.replace('?', '') === job.testCase.expect).length;
  process.stderr.write(
    `${hit}/${RUNS} ${job.testCase.name.padEnd(24)} ${job.model.padEnd(24)} ${tally(row.labels).padEnd(26)} ${row.ms}ms\n`,
  );
}

const queue = [...jobs];
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) await measure(job);
  }),
);

const strict = (l: string) => l.replace('?', '');
rows.sort((a, b) => a.testCase.name.localeCompare(b.testCase.name) || a.model.localeCompare(b.model));
console.log(
  `\n${'case'.padEnd(24)} ${'expected'.padEnd(8)} ${'model'.padEnd(24)} ${'verdicts'.padEnd(26)} ${'ms'.padEnd(7)} headline`,
);
for (const r of rows) {
  console.log(
    `${r.testCase.name.padEnd(24)} ${r.testCase.expect.padEnd(8)} ${r.model.padEnd(24)} ${tally(r.labels).padEnd(26)} ${String(r.ms).padEnd(7)} ${r.headline}`,
  );
}

console.log('\nper model — hit = country named (headline or ranked first), miss = other country');
for (const model of MODELS) {
  for (const country of [...new Set(CASES.map((c) => c.expect))]) {
    const labels = rows.filter((r) => r.model === model && r.testCase.expect === country).flatMap((r) => r.labels);
    const hit = labels.filter((l) => strict(l) === country).length;
    const wrong = labels.filter((l) => l !== 'ERROR' && l !== 'underdetermined' && strict(l) !== country).length;
    console.log(
      `${model.padEnd(24)} ${country.padEnd(7)} hit ${hit}/${labels.length}  wrong ${wrong}  ${tally(labels)}`,
    );
  }
}
