/**
 * LANG_REQ prompt variants. Goal: never drop an English-only or worldwide job;
 * expected=true means a non-allowed language is required.
 *
 *   pnpm exec evalite run lang-req             # just this bench
 *   pnpm eval / pnpm eval:run                  # watch UI :3006 / all benches
 *
 * Answers {"requiresOtherLanguage": bool}. The ACTIVE variant mirrors
 * LANGUAGE_REQ_PROMPT in .env; scaffolding lives in eval-harness.ts.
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

const cases = loadCases<Case>('lang-req-cases.json');

// Allowed languages injected into the prompts (default: English, Russian).
const ALLOWED = (process.env.ALLOWED_LANGUAGES ?? 'English,Russian')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .join(', ');

// ACTIVE = v6-nationality-trap
const PROMPTS: Record<string, string> = {

  // ACTIVE — v6 base + dedicated "nationality adjective != language name" trap +
  // concrete Ukrainian example. granite4.1:8b: 100% on the fixture (saturates).
  'v6-nationality-trap': `You are a job-posting classifier. Determine whether this job posting REQUIRES the applicant to speak, write, or demonstrate proficiency in any language OTHER THAN: ${ALLOWED}.

DEFAULT ANSWER IS FALSE. Most global remote jobs require only English. Flip to TRUE only when you can quote a phrase matching ONE of these patterns:
  ✓ "<non-allowed language> required", "must speak <language>", "fluent <language>", "native <language> speaker", "<language> C1/C2/B1/B2 level"
  ✓ "<non-allowed language> AND English mandatory", "bilingual <non-allowed language>"

TRAP PHRASES — return FALSE for all of these:
  ✗ "<language> is not required" or "(X is a plus/nice-to-have)" → optional
  ✗ "<nationality> teachers/tutors/instructors" (e.g. "Ukrainian teachers", "French instructors") → staff nationality, not applicant requirement
  ✗ Company offers "<language> classes/courses" → a perk for the employee
  ✗ Company name or job title in another language
  ✗ Location / timezone (e.g. "Warsaw, Poland", "CET timezone")
  ✗ "international team", "global clients", "multilingual environment"
  ✗ EEO / diversity statements

KEY DISTINCTION — "Ukrainian teachers" means teachers who ARE Ukrainian (nationality), NOT a requirement to speak Ukrainian.

Examples — TRUE:
  "Native Polish + fluent English (C1/C2)" → true
  "Proficiency in German is a must" → true
  "C1 level in English and Polish" → true
  "Fluent French and English mandatory" → true

Examples — FALSE:
  "Free English classes with native speakers or Ukrainian teachers" → false (Ukrainian = nationality of teachers, not a language the applicant must speak)
  "French is not required" → false (negation)
  "Fluent English C1 level" → false (allowed language)

Return ONLY: {"requiresOtherLanguage": true} or {"requiresOtherLanguage": false}.`,


  // v11 — v6 base but puts trap examples BEFORE the positive list. Best at 3b
  // (67% acc, 40% lang-req recall) where v6/XML degrade; ties at 100% on 8b.
  'v11-trap-first-exact': `You are a job-posting classifier. Does this job posting REQUIRE YOU (the applicant) to speak a language other than ${ALLOWED}?

STOP — check these FALSE patterns BEFORE anything else:
  • "Free [X] classes, with native speakers or [nationality] teachers" → company is offering language classes as a perk. FALSE.
  • "[nationality] teachers / tutors / instructors" → nationality of the teaching staff. FALSE.
  • "[language] is not required" → explicitly optional. FALSE.
  • "free [language] classes / courses" → employee perk. FALSE.
  • location, timezone, company name in another language → FALSE.

Only return TRUE if the posting says YOU must speak/write a non-allowed language:
  ✓ "must speak German", "native Polish speaker", "Polish C1", "C1 level in English and Polish", "fluent French mandatory", "proficiency in German is a must"

Return ONLY: {"requiresOtherLanguage": true} or {"requiresOtherLanguage": false}.`,

  // XML, traps-checked-first. The trap-first ordering was what lifted the weak
  // model (cf. v11-trap-first-exact). Structured so the model rules OUT perks /
  // nationality / negations before it can ever match a positive signal.
  'v13-xml-traps-first': `<task>
Does this posting REQUIRE the applicant (YOU) to speak/write/prove a language OTHER THAN ${ALLOWED}? Output {"requiresOtherLanguage": true|false}. Default FALSE.
</task>

<step1_rule_out priority="check first, these are always FALSE">
- "<language> is not required", "(X is a plus / nice-to-have)" → optional
- "<nationality> teachers/tutors/instructors" (e.g. "Ukrainian teachers") → staff nationality, NOT a requirement to speak it
- company offers "<language> classes/courses/lessons" → an employee perk
- a location / timezone / company name / job title in another language
- "international team", "global clients", "multilingual environment", EEO/diversity text
If the only non-English mention falls here → FALSE.
</step1_rule_out>

<step2_flag_true only="if a phrase demands YOU speak it">
- "<non-allowed language> required", "must speak <language>", "fluent <language>", "native <language> speaker", "<language> C1/C2/B1/B2"
- "<non-allowed language> AND English mandatory", "bilingual <non-allowed language>"
</step2_flag_true>

<key_distinction>
"Ukrainian teachers" = teachers who ARE Ukrainian (nationality). It is NOT a requirement to speak Ukrainian → FALSE.
</key_distinction>

<examples>
<example verdict="false">Free English classes with native speakers or Ukrainian teachers</example>
<example verdict="false">French is not required</example>
<example verdict="false">Fluent English C1 level</example>
<example verdict="true">Native Polish + fluent English (C1/C2)</example>
<example verdict="true">Proficiency in German is a must</example>
<example verdict="true">Fluent French and English mandatory</example>
</examples>

Return ONLY: {"requiresOtherLanguage": true} or {"requiresOtherLanguage": false}.`,

};

type Variant = { name: string; prompt: string };
const variants = Object.entries(PROMPTS).map(([name, prompt]) => ({ name, input: { name, prompt } }));
const progress = makeProgress(cases.length * variants.length * trialCount);

const TRUE_LABEL = 'other-lang';
const FALSE_LABEL = 'ok';

evalite.each<Variant>(variants)('lang-req', {
  trialCount,
  data: async () =>
    cases.map((c) => ({ input: { body: c.body, note: c.note }, expected: c.expected })),

  task: async (input, variant): Promise<boolean | null> => {
    const verdict = await classifyBool({
      prompt: variant.prompt,
      text: input.body,
      field: 'requiresOtherLanguage',
      truncate: true,
    });
    progress(variant.name, verdict === null ? 'null' : verdict ? TRUE_LABEL : FALSE_LABEL, input.note);
    return verdict;
  },

  // costlyClass=false: never drop a negative (e.g. a worldwide/allowed-language job)
  scorers: [boolAccuracyScorer, recallWeightedScorer(false)],
  columns: boolColumns(TRUE_LABEL, FALSE_LABEL),
});
