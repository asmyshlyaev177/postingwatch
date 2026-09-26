/**
 * ELIGIBILITY prompt variants. Goal: never drop a WORLDWIDE-eligible role;
 * expected=true means the job requires citizenship or clearance.
 *
 *   pnpm exec evalite run eligibility          # just this bench
 *   pnpm eval / pnpm eval:run                  # watch UI :3006 / all benches
 *
 * Answers {"requiresGovEligibility": bool}. The ACTIVE variant mirrors
 * ELIGIBILITY_PROMPT in .env; scaffolding lives in eval-harness.ts.
 */
import { evalite } from 'evalite';
import {
  loadCases,
  makeProgress,
  classifyBool,
  trialCount,
  boolAccuracyScorer,
  recallWeightedScorer,
  boolColumns,
} from './eval-harness.js';

interface Case {
  body: string;
  expected: boolean;
  note: string;
}

const cases = loadCases<Case>('eligibility-cases.json');

// ACTIVE = v15-truthif-first-order (mirrors ELIGIBILITY_PROMPT in .env)
//
// Benchmarked 2026-07-23 on granite4.1:8b Q4_K_M at T=0 (deterministic), 24-case
// fixture. FP = dropped a VALID worldwide job = the costly mistake.
//   v15   95.8%  FN=1  FP=0   ← ACTIVE. Only miss is Synanetics, which
//                               src/location/outside-exclusion.ts catches
//                               deterministically before the LLM ever runs.
//   v18   95.8%  FN=0  FP=1   ← same accuracy, but its "residency overrides
//                               sponsorship" line makes it drop Walter Bacon.
//                               Trading FN for FP is the wrong direction here.
//   v12   91.7%  FN=2  FP=0   ← previously active
//   v9           FN=2  FP=2   ← unsafe, retired
// Earlier rankings taken at Ollama's default temperature were unreliable: under
// v12 the same prompt+model spanned 79.2%–95.8% across runs. v15 is also
// temperature-insensitive (same score at T=0/0.2/0.8) where v12 was not.
const PROMPTS: Record<string, string> = {
  // Prose baseline (was active on gemma3-UNCENSORED:4b). On granite4.1:8b it
  // trails v12: 79% global recall, 5 FP. Kept as the prose reference point.
  'v9-default-false': `Decide if the job posting REQUIRES the applicant to hold citizenship of a specific country, residency in a specific country, or a government security clearance.

DEFAULT ANSWER IS FALSE. Most jobs are globally open — they only mention citizenship/clearance if it's a hard gate, and they use very specific wording when they do.

Flip to TRUE only when you can quote a literal phrase matching ONE of these:
  ✓ "Secret Clearance", "Top Secret", "TS/SCI", "SC/DV", "Public Trust", "security clearance required", "active clearance"
  ✓ "must be a US citizen", "US citizens only", "Canadian Citizen", "UK national", "must be a citizen of <country>"
  ✓ "Permanent Resident" of a specific country in the requirements
  ✓ "must reside in the <Country>", "must be based in the <Country>"
  ✓ "ITAR", "US Persons only", "export-controlled"
  ✓ A US-located role that EXPLICITLY says BOTH "authorized to work in the United States" AND "no/unable to offer visa sponsorship"

TRAP PHRASES — these do NOT mean restricted, return FALSE:
  ✗ "we sponsor [event/conference/charity/community]" → the company funds events, irrelevant
  ✗ "Will sponsor" listed as a benefit → visa-friendly, not restricted
  ✗ "No need for visa sponsorship" on a non-US role (Ireland, Poland, Bulgaria, Ukraine, France, etc.) → just a local-hire job
  ✗ "national origin" in EEO/equal-opportunity paragraphs
  ✗ "CET timezone", "EMEA", "Pacific/Central/Eastern US time zone", "+/- 3 hours of CET" → time, not citizenship
  ✗ Single non-US country location (Bulgaria, Ukraine, Poland, France, Italy, Spain, Switzerland, Germany, Ireland, Netherlands, etc.) on its own
  ✗ Mention of company offices in various countries
  ✗ Background checks, drug tests, "must pass a screening"
  ✗ A skills list that contains "TS" (TypeScript) or "ATS" (applicant tracking) — they look like clearance codes but are not

If none of the ✓ rules clearly fire, return FALSE.

Examples — TRUE:
  "Lockheed Martin … Secret Clearance" → true
  "Slate Auto, Remote — Applicants must be authorized to work in the United States on a permanent basis. We are unable to offer visa sponsorship" → true
  "Truss — Remote (CA). You must be a Canadian Citizen or permanent resident; we will not sponsor your visa" → true
  "Next Match AI — 100% Remote (Must reside in the UAE)" → true
  "Turing AI Training (US-based)" → true

Examples — FALSE:
  "EPAM Ukraine … We sponsor the BIMA Digital Day annually" → false (event sponsorship)
  "Fruition Group — Ireland, no need for visa sponsorship, authorized to work in Ireland" → false (non-US, local-only)
  "Matrix Eastern Europe — Poland, no need for visa sponsorship" → false
  "emerchantpay — Sofia Bulgaria, fully distributed remote" → false
  "Proxify — CET timezone (+/- 3 hours)" → false (time zone)
  "Upsun — France/Germany/Spain/US, unable to provide visa sponsorship at this time" → false (multi-country)

Return ONLY: {"requiresGovEligibility": true} or {"requiresGovEligibility": false}.`,

  // Superseded by v15 on 2026-07-23. Its country gate ("no visa sponsorship"
  // restricts US roles only) plus the verbatim-quote requirement fixed the
  // EPAM/Ukraine false positives and keeps FP=0, but it scores 87.5% (FN=3) at
  // T=0, losing KSN AWS, and its borderline calls flip under sampling
  // (79.2%–95.8% across runs at default temperature).
  'v12-xml-country-gate': `<task>
Decide if the posting REQUIRES a specific country's citizenship/residency or a government security clearance. Output {"requiresGovEligibility": true|false}. The default is FALSE.
</task>

<decision_procedure>
1. Find the role's country. If it is a single NON-US country (Ukraine, Poland, Bulgaria, Romania, France, Germany, Spain, Italy, Ireland, Netherlands, India, etc.), then "no visa sponsorship" / "authorized to work in <that country>" just means a local hire → FALSE. Only a clearance or an explicit citizenship demand can make a non-US role TRUE.
2. To answer TRUE you must be able to copy a LITERAL phrase from the posting that matches <true_if>. If you cannot quote an exact phrase, answer FALSE.
3. If a phrase matches <trap_phrases>, it does NOT count — keep looking; if nothing else fires, FALSE.
</decision_procedure>

<true_if>
- clearance: "Secret", "Top Secret", "TS/SCI", "SC/DV", "Public Trust", "security clearance required", "active clearance"
- citizenship: "must be a US citizen", "US citizens only", "Canadian Citizen", "UK national", "must be a citizen of <country>"
- residency: "must reside in <Country>", "must be based in <Country>", "Permanent Resident" of a named country
- export control: "ITAR", "US Persons only", "export-controlled"
- a US role that says BOTH "authorized to work in the United States" AND "no/unable to offer visa sponsorship"
</true_if>

<trap_phrases>
- event/charity/community sponsorship; "will sponsor" as a benefit
- "no visa sponsorship" on a NON-US role (rule 1)
- "national origin" in EEO/equal-opportunity text
- timezone phrases: "CET", "EMEA", "+/- 3 hours of CET", "Eastern/Pacific time"
- a lone non-US country location; offices in multiple countries; multi-country listings
- background checks, drug tests, screenings
- "TS" (TypeScript) or "ATS" (applicant tracking) in a skills list
</trap_phrases>

<examples>
<example verdict="true">Walter Bacon — Senior Frontend (US). Applicants must be authorized to work in the United States; we do not offer visa sponsorship.</example>
<example verdict="true">Lockheed Martin … Secret Clearance</example>
<example verdict="true">Next Match AI — 100% Remote (Must reside in the UAE)</example>
<example verdict="false">EPAM — Principal Engineer (.NET, React, Azure, AI), Ukraine</example>
<example verdict="false">EPAM — Lead Full Stack AI Engineer, Ukraine</example>
<example verdict="false">Matrix — Poland, no need for visa sponsorship</example>
<example verdict="false">Proxify — CET timezone (+/- 3 hours)</example>
<example verdict="false">Upsun — France/Germany/Spain/US, unable to provide visa sponsorship at this time</example>
</examples>

Return ONLY: {"requiresGovEligibility": true} or {"requiresGovEligibility": false}.`,

  // v13/v13b (an "outside-exclusion" true_if trigger, loose then tightened
  // then minimal) are dropped: all bled false positives onto Upsun's legitimate
  // multi-country listing, and v14 fixes the same bug with no new trigger
  // category. Full text in git history.

  // v14 — the root cause, no new trigger category. Synanetics' "you must be
  // based in the UK and hold the right to work in the UK" ALREADY matches v12's
  // <true_if> residency line, and v12 still says FALSE — so rule 1 is
  // suppressing a true_if match rather than a category being missing, and
  // v13/v13b were solving the wrong problem. This leaves
  // true_if/trap_phrases/examples byte-for-byte identical and patches ONLY rule
  // 1's wording, so it stops swallowing residency phrases that sit beside
  // sponsorship language in one sentence.
  'v14-rule1-residency-override': `<task>
Decide if the posting REQUIRES a specific country's citizenship/residency or a government security clearance. Output {"requiresGovEligibility": true|false}. The default is FALSE.
</task>

<decision_procedure>
1. Find the role's country. If it is a single NON-US country (Ukraine, Poland, Bulgaria, Romania, France, Germany, Spain, Italy, Ireland, Netherlands, India, etc.), then generic phrases like "no visa sponsorship" or "authorized to work in <that country>" ALONE just mean an ordinary local hire → FALSE. This default does NOT apply if the posting separately states a residency phrase from <true_if> (e.g. "must be based in <Country>", "must reside in <Country>") — a residency requirement always overrides this default, even when sponsorship wording sits in the very same sentence. Only a clearance, an explicit citizenship demand, or such a residency phrase can make a non-US role TRUE.
2. To answer TRUE you must be able to copy a LITERAL phrase from the posting that matches <true_if>. If you cannot quote an exact phrase, answer FALSE.
3. If a phrase matches <trap_phrases>, it does NOT count — keep looking; if nothing else fires, FALSE.
</decision_procedure>

<true_if>
- clearance: "Secret", "Top Secret", "TS/SCI", "SC/DV", "Public Trust", "security clearance required", "active clearance"
- citizenship: "must be a US citizen", "US citizens only", "Canadian Citizen", "UK national", "must be a citizen of <country>"
- residency: "must reside in <Country>", "must be based in <Country>", "Permanent Resident" of a named country
- export control: "ITAR", "US Persons only", "export-controlled"
- a US role that says BOTH "authorized to work in the United States" AND "no/unable to offer visa sponsorship"
</true_if>

<trap_phrases>
- event/charity/community sponsorship; "will sponsor" as a benefit
- "no visa sponsorship" on a NON-US role, with no residency phrase present (rule 1)
- "national origin" in EEO/equal-opportunity text
- timezone phrases: "CET", "EMEA", "+/- 3 hours of CET", "Eastern/Pacific time"
- a lone non-US country location; offices in multiple countries; multi-country listings
- background checks, drug tests, screenings
- "TS" (TypeScript) or "ATS" (applicant tracking) in a skills list
</trap_phrases>

<examples>
<example verdict="true">Walter Bacon — Senior Frontend (US). Applicants must be authorized to work in the United States; we do not offer visa sponsorship.</example>
<example verdict="true">Lockheed Martin … Secret Clearance</example>
<example verdict="true">Next Match AI — 100% Remote (Must reside in the UAE)</example>
<example verdict="false">EPAM — Principal Engineer (.NET, React, Azure, AI), Ukraine</example>
<example verdict="false">EPAM — Lead Full Stack AI Engineer, Ukraine</example>
<example verdict="false">Matrix — Poland, no need for visa sponsorship</example>
<example verdict="false">Proxify — CET timezone (+/- 3 hours)</example>
<example verdict="false">Upsun — France/Germany/Spain/US, unable to provide visa sponsorship at this time</example>
</examples>

Return ONLY: {"requiresGovEligibility": true} or {"requiresGovEligibility": false}.`,

  // ACTIVE since 2026-07-23, mirroring ELIGIBILITY_PROMPT in .env. Reorders the
  // decision procedure rather than patching rule 1's wording: v12/v14 put the
  // "single-country = local hire" dismissal first and the true_if quote-match
  // second, and the model short-circuits on the dismissal before ever reaching
  // true_if. Checking true_if FIRST, with the local-hire default only as
  // fallback, scores 91.7% (FN=2, FP=0) against v12's 87.5% and fixes KSN AWS.
  // An unambiguous procedure also made it temperature-insensitive — identical
  // at T=0/0.2/0.8, where v12 swung 12.5 points. Still missed: Walter Bacon (a
  // US role routed through rule 3's non-US carve-out) and Synanetics (caught
  // deterministically by src/location/outside-exclusion.ts).
  'v15-truthif-first-order': `<task>
Decide if the posting REQUIRES a specific country's citizenship/residency or a government security clearance. Output {"requiresGovEligibility": true|false}. The default is FALSE.
</task>

<decision_procedure>
1. Scan for a LITERAL phrase matching <true_if>. If you find one, quote it mentally and go to step 2. If you find none at all, skip to step 3.
2. If a phrase matches <trap_phrases> instead — it does NOT count as a true_if match; treat it as if step 1 found nothing and go to step 3. Otherwise (a genuine true_if match survives), answer TRUE.
3. No valid true_if match survived. If the role's country is a single NON-US country (Ukraine, Poland, Bulgaria, Romania, France, Germany, Spain, Italy, Ireland, Netherlands, India, etc.) and all you have is generic "no visa sponsorship" / "authorized to work in <that country>" wording, that is an ordinary local hire → FALSE. Otherwise → FALSE (default).
</decision_procedure>

<true_if>
- clearance: "Secret", "Top Secret", "TS/SCI", "SC/DV", "Public Trust", "security clearance required", "active clearance"
- citizenship: "must be a US citizen", "US citizens only", "Canadian Citizen", "UK national", "must be a citizen of <country>"
- residency: "must reside in <Country>", "must be based in <Country>", "Permanent Resident" of a named country
- export control: "ITAR", "US Persons only", "export-controlled"
- a US role that says BOTH "authorized to work in the United States" AND "no/unable to offer visa sponsorship"
</true_if>

<trap_phrases>
- event/charity/community sponsorship; "will sponsor" as a benefit
- "no visa sponsorship" on a NON-US role, when no residency phrase is present
- "national origin" in EEO/equal-opportunity text
- timezone phrases: "CET", "EMEA", "+/- 3 hours of CET", "Eastern/Pacific time"
- a lone non-US country location; offices in multiple countries; multi-country listings
- background checks, drug tests, screenings
- "TS" (TypeScript) or "ATS" (applicant tracking) in a skills list
</trap_phrases>

<examples>
<example verdict="true">Walter Bacon — Senior Frontend (US). Applicants must be authorized to work in the United States; we do not offer visa sponsorship.</example>
<example verdict="true">Lockheed Martin … Secret Clearance</example>
<example verdict="true">Next Match AI — 100% Remote (Must reside in the UAE)</example>
<example verdict="false">EPAM — Principal Engineer (.NET, React, Azure, AI), Ukraine</example>
<example verdict="false">EPAM — Lead Full Stack AI Engineer, Ukraine</example>
<example verdict="false">Matrix — Poland, no need for visa sponsorship</example>
<example verdict="false">Proxify — CET timezone (+/- 3 hours)</example>
<example verdict="false">Upsun — France/Germany/Spain/US, unable to provide visa sponsorship at this time</example>
</examples>

Return ONLY: {"requiresGovEligibility": true} or {"requiresGovEligibility": false}.`,

  // v16/v17 (an unconditional multi-country hard gate as rule 0, and a
  // JSON-native chain-of-thought "reasoning" field) are dropped: both regressed
  // Upsun to 4/4 false positives despite being designed to prevent exactly
  // that, and v17 also destabilized Next Match AI UAE. Chain-of-thought is
  // worth another look on a bigger model. Full text in git history.

  // v18 merges the two variants that each regressed nothing in isolation. v14's
  // explicit "residency overrides nearby sponsorship wording" took Synanetics
  // 0/4 → 2/4; v15's reordering fixed KSN AWS (0/4 → 4/4) and improved Walter
  // Bacon (0/4 → 3/4) while leaving Synanetics at 0/4 — reordering alone can't
  // reach the residency case, the model has to be told not to let "hold the
  // right to work in <Country>" crowd out "must be based in <Country>" in one
  // sentence. No outside-exclusion category, for the reason in the v13 note.
  //
  // NOT ACTIVE. It ties v15 at 95.8% but via FN=0/FP=1 rather than FN=1/FP=0:
  // the residency-override line fires on Walter Bacon, a USA-or-Canada role
  // whose only signal is a "no visa sponsorship" chip, and drops a valid job. A
  // missed restricted job is recoverable — Synanetics, v15's one miss, is
  // caught by the regex pre-filter — while a dropped valid job is not.
  'v18-merged-order-and-override': `<task>
Decide if the posting REQUIRES a specific country's citizenship/residency or a government security clearance. Output {"requiresGovEligibility": true|false}. The default is FALSE.
</task>

<decision_procedure>
1. Scan for a LITERAL phrase matching <true_if>. If you find one, quote it mentally and go to step 2. If you find none at all, go to step 3. A residency phrase ("must be based in <Country>", "must reside in <Country>") counts as a match even when sponsorship wording ("no visa sponsorship", "hold the right to work in <Country>") sits in the very same sentence — don't let the sponsorship phrasing distract you from a residency phrase that is also present.
2. If a phrase matches <trap_phrases> instead — it does NOT count as a true_if match; treat it as if step 1 found nothing and go to step 3. Otherwise (a genuine true_if match survives), answer TRUE.
3. No valid true_if match survived. If the role's country is a single NON-US country and all you have is generic "no visa sponsorship" / "authorized to work in <that country>" wording, that is an ordinary local hire → FALSE. Otherwise → FALSE (default).
</decision_procedure>

<true_if>
- clearance: "Secret", "Top Secret", "TS/SCI", "SC/DV", "Public Trust", "security clearance required", "active clearance"
- citizenship: "must be a US citizen", "US citizens only", "Canadian Citizen", "UK national", "must be a citizen of <country>"
- residency: "must reside in <Country>", "must be based in <Country>", "Permanent Resident" of a named country
- export control: "ITAR", "US Persons only", "export-controlled"
- a US role that says BOTH "authorized to work in the United States" AND "no/unable to offer visa sponsorship"
</true_if>

<trap_phrases>
- event/charity/community sponsorship; "will sponsor" as a benefit
- "no visa sponsorship" on a NON-US role, when no residency phrase is present
- "national origin" in EEO/equal-opportunity text
- timezone phrases: "CET", "EMEA", "+/- 3 hours of CET", "Eastern/Pacific time"
- a lone non-US country location; offices in multiple countries; multi-country listings
- background checks, drug tests, screenings
- "TS" (TypeScript) or "ATS" (applicant tracking) in a skills list
</trap_phrases>

<examples>
<example verdict="true">Walter Bacon — Senior Frontend (US). Applicants must be authorized to work in the United States; we do not offer visa sponsorship.</example>
<example verdict="true">Lockheed Martin … Secret Clearance</example>
<example verdict="true">Next Match AI — 100% Remote (Must reside in the UAE)</example>
<example verdict="false">EPAM — Principal Engineer (.NET, React, Azure, AI), Ukraine</example>
<example verdict="false">EPAM — Lead Full Stack AI Engineer, Ukraine</example>
<example verdict="false">Matrix — Poland, no need for visa sponsorship</example>
<example verdict="false">Proxify — CET timezone (+/- 3 hours)</example>
<example verdict="false">Upsun — France/Germany/Spain/US, unable to provide visa sponsorship at this time</example>
</examples>

Return ONLY: {"requiresGovEligibility": true} or {"requiresGovEligibility": false}.`,
};

type Variant = { name: string; prompt: string };
const variants = Object.entries(PROMPTS).map(([name, prompt]) => ({
  name,
  input: { name, prompt },
}));
const progress = makeProgress(cases.length * variants.length * trialCount);

const TRUE_LABEL = 'restricted';
const FALSE_LABEL = 'global';

evalite.each<Variant>(variants)('eligibility', {
  trialCount,
  data: async () =>
    cases.map((c) => ({ input: { body: c.body, note: c.note }, expected: c.expected })),

  task: async (input, variant): Promise<boolean | null> => {
    const verdict = await classifyBool({
      prompt: variant.prompt,
      text: input.body,
      field: 'requiresGovEligibility',
      truncate: true,
    });
    progress(
      variant.name,
      verdict === null ? 'null' : verdict ? TRUE_LABEL : FALSE_LABEL,
      input.note,
    );
    return verdict;
  },

  // costlyClass=false: never drop a negative (e.g. a worldwide/allowed-language job)
  scorers: [boolAccuracyScorer, recallWeightedScorer(false)],
  columns: boolColumns(TRUE_LABEL, FALSE_LABEL),
});
