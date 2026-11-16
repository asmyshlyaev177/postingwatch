// Each FACT rule is copied from the merged prompt on purpose, so the two can be tuned apart.
// Bench an edit with `pnpm --filter @postingwatch/llm-bench probe-prescreen`.

// Imports nothing: settings-schema.ts uses this file, and what it reaches enters the dashboard typecheck.

export type PrescreenField =
  | 'isJob'
  | 'isRemote'
  | 'requiresGovEligibility'
  | 'requiresOtherLanguage'
  | 'belowMinSalary';

/** The order classify runs the matching model gates in. */
export const PRESCREEN_FIELDS: readonly PrescreenField[] = [
  'isJob',
  'isRemote',
  'requiresGovEligibility',
  'requiresOtherLanguage',
  'belowMinSalary',
];

export interface PrescreenQuestionText {
  instructions: string;
  criteria: { true: string; false: string };
}
export type PrescreenQuestionTexts = Record<PrescreenField, PrescreenQuestionText>;

export const DEFAULT_PRESCREEN_QUESTIONS: PrescreenQuestionTexts = {
  isJob: {
    // The company-paragraphs sentence lifted a posting that opens with three about-us paragraphs from 0.05 to 0.12-0.14 (2026-10-18).
    instructions: `The page is one specific job posting. It may open with several paragraphs about the company before it names the role.

Rules:
FACT 1 — isJob: is the main content a single specific job posting (not a list, homepage or login page)?`,
    criteria: {
      true: 'a single job posting with a role and its duties or requirements, even after paragraphs about the company, or one post naming a few roles with their shared duties and requirements',
      false:
        "a job list, search results, company or careers homepage, login or error page, article, a recruiter's or marketplace's pitch for unnamed roles at many companies, or an expired/removed posting notice",
    },
  },
  isRemote: {
    // Only regular in-person work drops a remote role; retreats and offsites keep it.
    instructions: `The role can be done remotely, with no regular in-person work after hire.

Rules:
FACT 2 — isRemote: must the person regularly work in person AFTER hire?
  false when the ROLE states: a weekly or monthly in-office cadence ("3 days/week in office", "in the office once a month"); a hybrid label ("(Hybrid)", "Hybrid in <City>"); a relocation REQUIREMENT ("must relocate", "must be based in <city>"); living within commuting distance of an office; or on-site work as part of the duties ("on-site at client sites", "on-site when a deployment calls for it").
  true when: the body says remote/100% remote/Anywhere; or the only in-person time is rare and apart from daily work — company or team offsites, retreats or meetups (yearly or quarterly), conferences, an onboarding week, "occasional travel", "occasional in-person meetings"; or onsite is mentioned only for the interview stage; or the body is silent (a listing badge alone is NOT evidence).
  Relocation ASSISTANCE offered as a perk is not a relocation requirement.
  Remote on offer wins: when the posting gives remote and in-person options side by side ("fully remote, OR hybrid if you live close enough"), or its office rule applies only to hires near an office while others work remotely ("2 office days a week for candidates based in London; remote elsewhere"), answer true. A NEGATED option is not on offer ("fully in person, with NO hybrid or remote possibility"), and a schedule split between remote and office days is hybrid, not a choice ("hybrid, up to 60% remote", "part-time remote telework", "work at a facility or part-time remotely").
  A place name is NEVER evidence for this fact.`,
    criteria: {
      true: 'no regular in-person work after hire: remote, silent, or in-person only for rare offsites, retreats, conferences, onboarding or occasional travel; or remote offered to those away from an office',
      false:
        'a weekly or monthly office cadence, hybrid label, relocation requirement, living near an office, or on-site work as part of the duties',
    },
  },
  requiresGovEligibility: {
    // Where the applicant may live is the geo bucket, never this drop: "must reside in <Country>" here dropped 28 of 331 (2026-11-15).
    instructions: `The posting requires the applicant to hold a specific document: a country's citizenship or nationality, a specific visa or immigration status, or a government security clearance.

Rules:
FACT 5 — requiresGovEligibility: does the posting REQUIRE the applicant to hold a specific document: a country's citizenship or nationality, a specific visa or immigration status, or a government security clearance?
  true for: "Secret"/"Top Secret"/"TS/SCI"/"Public Trust"/"security clearance" in any country ("SC cleared", "SC eligible", "eSC/eDV required"); "must be a US citizen"/"US citizens only"/"<nationality> nationals only"; a named visa or status ("H-1B", "OPT", "green card holders only", "U.S. visa required"); ITAR/"US Persons only"/eligibility to access technology under U.S. export control laws; or US work authorization in any wording, a US work status the applicant must already hold — "authorized to work in the United States", "must be legally authorized to work in the US", "authorized to work in the United States" with "no visa sponsorship", "candidates who can work without any visa sponsorship", "no C2C / no sponsorship", "must be authorized to work in the US without sponsorship now or in the future".
  NOT true for WHERE the applicant must live or may work, the US included: "must be based in the UK", "must reside in Canada", "applicants must be based in the United States", "remote from any region of Russia", a local employment contract, "right to work in the UK/EU/India", a citizenship a work or residence permit can replace ("EU passport or a valid work permit"), and "no visa sponsorship" on a NON-US role. A residence rule that EXCLUDES a country ("legal residence outside Russia") requires no country at all.
  NOT true either for: event/charity sponsorship; "national origin" in EEO text; timezone phrases; background checks, BPSS included; a clearance that is only preferred; "TS" meaning TypeScript.
  In APPLY FORM QUESTIONS a citizenship, nationality or security-clearance question counts here, and so does a question about a SPECIFIC visa: one it names ("require sponsorship for employment visa status (e.g., H-1B)?", "work authorization through CPT, OPT or a green card?") or a US one, which US work authorization is ("Are you authorized to work in the U.S.?", "require visa sponsorship for employment in the US?"). A sponsorship question tied to no named country requires no specific visa and belongs to FACT 3: "require sponsorship for a visa to remain in your current location?", "in the country where the job is located", "sponsor an immigration-related employment benefit?", "Will you require sponsorship?". So do residence questions and work authorization for no named country ("Are you based in the US?", "right to work in the country you are applying to?").`,
    criteria: {
      true: 'a quotable citizenship, nationality, named visa or status, clearance, ITAR or US no-sponsorship requirement',
      false:
        'none of those; where the applicant must live or may work, EEO text, background checks and non-US no-sponsorship do not count',
    },
  },
  requiresOtherLanguage: {
    instructions: `The posting requires a human language other than {{langs}}.

Rules:
FACT 6 — requiresOtherLanguage: does the posting REQUIRE the applicant to speak, write or read a human language OTHER THAN {{langs}}?
  DEFAULT FALSE. true only for a quotable requirement: "<language> required", "must speak <language>", "fluent <language>", "native <language> speaker", "<language> C1/B2", "working knowledge of the <language> writing system".
  NOT true for: "<language> is a plus/nice-to-have"; a NATIONALITY of staff ("Ukrainian teachers"); free language classes as a perk; a company name; a location or timezone; "international team".
  A REQUIREMENT ANYWHERE WINS. Postings often name the same language twice — once as a hard requirement, once under Nice-to-Haves. Scan the WHOLE posting, including any header/meta line ("Language Requirement: Fluent German"), and answer true if ANY line states it as required. A "nice-to-have" mention does not cancel a requirement stated elsewhere; only answer false when EVERY mention is optional.`,
    criteria: {
      // Concrete phrases instead of an abstract rule: language drops went 26/40 to 37/40, no new false alarms.
      true: 'a sentence such as "fluent German required", "must speak French", "native Spanish speaker", "Dutch C1" or "Language Requirement: <language>" naming a language other than {{langs}}, anywhere in the posting',
      false:
        'no language other than {{langs}} is named as required; every mention says "a plus", "nice to have" or is a perk, nationality, place or company name',
    },
  },
  belowMinSalary: {
    instructions: `The posting states compensation whose top end is clearly below {{minMonthly}} USD per month.

Rules:
FACT 7 — belowMinSalary: does the posting state compensation clearly BELOW {{minMonthly}} USD per MONTH (= {{minAnnual}} USD/year = about {{minHourly}} USD/hour)?
  DEFAULT FALSE. Only true when you can quote a concrete figure whose TOP end is below that. A posting with no salary is false. Pay per task, piece or word counts only with the time it takes: convert by that time, and with no time given answer false. Equity, funding raised and donation totals are not compensation.
  Approximate USD value of one unit: EUR 1.1, GBP 1.3, CHF 1.2, CAD 0.73, AUD 0.65, PLN 0.27, BRL 0.18, INR 0.012, PHP 0.017, HUF 0.0028, UAH 0.024. A monthly figure in a non-USD currency must be converted before comparing.`,
    // The model missed "4,000 AUD / Month" and "Php 120,000/month" until given rates; salary drops 7/19 to 11-13/19.
    // Rates are 2026-10-18 and rough on purpose: the question is "clearly below", and the main model re-checks anything near it.
    criteria: {
      true: 'a posted pay figure whose top end, converted to USD per month, is under {{minMonthly}}: for example under {{minAnnual}} USD a year or under {{minHourly}} USD an hour',
      false:
        'no pay figure stated, or the top end is {{minMonthly}} USD a month ({{minAnnual}} a year) or more',
    },
  },
};

const YES_PREFIX = 'YES: ';
const NO_PREFIX = 'NO: ';
// One word only, so a Markdown heading of several words inside the instructions stays text.
const HEADER_PATTERN = /^#\s+(\S+)\s*$/;

/** The PRESCREEN_PROMPT text: a `# field` section per question, criteria on YES:/NO: lines. */
export function renderPrescreenPrompt(questions: PrescreenQuestionTexts): string {
  return PRESCREEN_FIELDS.map((field) => {
    const { instructions, criteria } = questions[field];
    return [
      `# ${field}`,
      instructions,
      YES_PREFIX + criteria.true,
      NO_PREFIX + criteria.false,
    ].join('\n');
  }).join('\n\n');
}

export const DEFAULT_PRESCREEN_PROMPT = renderPrescreenPrompt(DEFAULT_PRESCREEN_QUESTIONS);

type PromptLine =
  | { kind: 'header'; name: string }
  | { kind: 'yes' | 'no'; text: string; raw: string }
  | { kind: 'text'; raw: string };

interface DraftSection {
  field: PrescreenField;
  body: string[];
  yes: string | null;
  no: string | null;
}

function classifyLine(raw: string): PromptLine {
  const header = HEADER_PATTERN.exec(raw);
  if (header) return { kind: 'header', name: header[1] };
  if (raw.startsWith(YES_PREFIX))
    return { kind: 'yes', text: raw.slice(YES_PREFIX.length).trim(), raw };
  if (raw.startsWith(NO_PREFIX))
    return { kind: 'no', text: raw.slice(NO_PREFIX.length).trim(), raw };
  return { kind: 'text', raw };
}

const isPrescreenField = (name: string): name is PrescreenField =>
  (PRESCREEN_FIELDS as readonly string[]).includes(name);

function startSection(name: string, seen: ReadonlySet<PrescreenField>): DraftSection {
  if (!isPrescreenField(name)) {
    throw new Error(`"# ${name}" is not a pre-screen question; use ${PRESCREEN_FIELDS.join(', ')}`);
  }
  if (seen.has(name)) throw new Error(`${name}: the "# ${name}" section appears twice`);
  return { field: name, body: [], yes: null, no: null };
}

/** The first YES: and NO: lines are the criteria; a later one is instructions like any other line. */
function addLine(section: DraftSection, line: Exclude<PromptLine, { kind: 'header' }>): void {
  if (line.kind === 'yes' && section.yes === null) section.yes = line.text;
  else if (line.kind === 'no' && section.no === null) section.no = line.text;
  else section.body.push(line.raw);
}

function consumeLine(sections: DraftSection[], raw: string, lineNumber: number): void {
  const line = classifyLine(raw);
  if (line.kind === 'header') {
    sections.push(startSection(line.name, new Set(sections.map((section) => section.field))));
    return;
  }
  const current = sections.at(-1);
  if (current) {
    addLine(current, line);
    return;
  }
  if (raw.trim() !== '') {
    throw new Error(`line ${lineNumber} comes before the first "# ${PRESCREEN_FIELDS[0]}" section`);
  }
}

function splitSections(text: string): DraftSection[] {
  const sections: DraftSection[] = [];
  text.split(/\r?\n/).forEach((raw, index) => consumeLine(sections, raw, index + 1));
  return sections;
}

function dropTrailingBlankLines(lines: string[]): string[] {
  const end = lines.findLastIndex((line) => line.trim() !== '');
  return lines.slice(0, end + 1);
}

function finishSection({ field, body, yes, no }: DraftSection): PrescreenQuestionText {
  if (!yes) throw new Error(`${field}: needs a "YES: <when the answer is yes>" line`);
  if (!no) throw new Error(`${field}: needs a "NO: <when the answer is no>" line`);
  const instructions = dropTrailingBlankLines(body).join('\n');
  if (instructions.trim() === '')
    throw new Error(`${field}: has no instructions above its criteria`);
  return { instructions, criteria: { true: yes, false: no } };
}

/** The questions a PRESCREEN_PROMPT text holds; throws naming the field and the problem. */
export function parsePrescreenPrompt(text: string): PrescreenQuestionTexts {
  const byField = new Map(splitSections(text).map((section) => [section.field, section]));
  const entries = PRESCREEN_FIELDS.map((field): [PrescreenField, PrescreenQuestionText] => {
    const section = byField.get(field);
    if (!section) throw new Error(`${field}: missing, add a "# ${field}" section`);
    return [field, finishSection(section)];
  });
  return Object.fromEntries(entries) as PrescreenQuestionTexts;
}

/** The parser's message for a broken text; null when it parses or is blank (the shipped wording). */
export function validatePrescreenPrompt(text: string): string | null {
  if (text.trim() === '') return null;
  try {
    parsePrescreenPrompt(text);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
