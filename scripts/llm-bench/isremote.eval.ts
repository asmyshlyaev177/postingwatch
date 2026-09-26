/**
 * IS_REMOTE prompt variants. The prompt answers two questions in one call:
 *
 *   isRemote — no in-person attendance AFTER hire. Remote recall is the
 *              priority metric: never drop a fully-remote role.
 *   geo      — where the employer will hire. The prompt reports facts and
 *              src/remote-scope.ts scores them (worldwide, an ALLOWED_LOCATION,
 *              or >= 3 distinct places passes; 1-2 is out of reach). The mirror
 *              goal: never let a single-country role through, since those are
 *              what waste applications.
 *
 *   pnpm exec evalite run isremote             # just this bench
 *   pnpm eval / pnpm eval:run                  # watch UI :3006 / all benches
 *
 * Answers {"isRemote", "hiringScope", "locations"}. The ACTIVE variant mirrors
 * IS_REMOTE_PROMPT in .env; scaffolding lives in eval-harness.ts.
 */
import { evalite } from 'evalite';
import { loadCases, makeProgress, classifyJson, trialCount } from './eval-harness.js';
import { scoreRemote } from '@jobbot/core/remote-scope';

interface Case {
  body: string;
  /** True = fully remote (no post-hire in-person attendance). */
  expected: boolean;
  /** True = reachable from the applicant's country. Defaults to true (fail-open). */
  expectedGeoOk?: boolean;
  note: string;
}

// The applicant's ALLOWED_LOCATIONS / threshold, pinned here so the bench score
// doesn't move when .env does.
const ALLOWED = ['georgia', 'tbilisi'];
const MIN_LOCATIONS = 3;

const cases = loadCases<Case>('isremote-cases.json');

// ACTIVE = v22-remote-plus-geo
const PROMPTS: Record<string, string> = {
  // ACTIVE — v16-v3-strict-anyinperson, the long-standing isRemote winner (100%
  // remote recall, 91% accuracy @8b), with the geo fact bolted on. That half
  // emits FACTS ONLY, a scope label plus the places named, because how many
  // places count as hiring across borders is a config knob in
  // src/remote-scope.ts rather than something to re-bench a prompt for.
  'v22-remote-plus-geo': `Read the job posting and report two facts. Output JSON:
{"isRemote": true|false, "hiringScope": "worldwide"|"limited"|"unspecified", "locations": ["<place>", ...]}

Decide FACT 1 completely before you look at FACT 2. They are independent: WHERE a company hires never tells you WHETHER the role is remote. A posting can be fully remote and still hire in one country only — that is {"isRemote": true} with a "limited" scope, not {"isRemote": false}.

=== FACT 1 — isRemote: is in-person attendance required AFTER you are hired? ===

NOT EVIDENCE for FACT 1 — a named place anywhere in the posting: "Remote in Germany", "Location: LATAM", "our LATAM remote team", "work from anywhere in Europe", "Remote — New York, NY". These answer FACT 2 only. A place name on its own NEVER makes isRemote false; only a stated in-person REQUIREMENT does.

CARVE-OUT (always applies first): the INTERVIEW process is not the job. Phrases like "final interview is an in-person onsite at our SF office" or "in-person final round" describe a one-off pre-hire visit and DO NOT make the role non-remote. Ignore interview-stage onsite when deciding.

The BODY is authoritative. A "Full TimeOn-site" badge attached to a "Remote in <city>" header is unreliable metadata; only flip to false when the BODY actually requires onsite POST-HIRE.

Relocation ASSISTANCE offered as a benefit ("relocation assistance where applicable", "we help with moving costs", "company-provided housing") is a perk, NOT a relocation requirement. Ignore it.

Output "isRemote": false when ANY of these are stated about the ROLE (not the interview):

1. Weekly in-office cadence: "N days/week in office", "N days per week onsite", "must be on-site Tue/Thu".
2. The title or location chrome labels the role hybrid: "(Hybrid)", "Hybrid in <City>", "Hybrid model with offices worldwide".
3. A relocation requirement: "must relocate", "must be based in <city>", "must relocate to <city> by <date>".
4. ANY recurring in-person attendance — even rare: "occasional travel", "occasional onsite", "occasional in-person collaboration", "teams meet 2-4 times yearly in person", "twice yearly", "annual offsites you must attend", "Out-of-state: 1-2 visits annually".

Output "isRemote": true when:
  • Body says "100% remote", "fully remote", "Full Time Remote", "Anywhere", "Remote-first" AND no in-person attendance is mentioned.
  • Onsite is mentioned ONLY for the interview stage (one-off, before hire).
  • Body never mentions in-person time anywhere (chrome alone is not enough).

=== FACT 2 — hiringScope + locations: where may the APPLICANT live? ===

This is about where the person applying must be, NOT where the company has offices.

"worldwide"  — the posting says it hires from anywhere: "work from anywhere", "anywhere in the world", "any country", "any timezone", "globally, no location requirement". Use "locations": [].
"limited"    — the posting names the countries, regions or timezones an applicant must be in, OR the role's location line names a place. Put each one in "locations".
"unspecified" — the posting never says where the applicant may live. Use "locations": [].

Work through these in order and stop at the first that applies:
  1. The posting says where the applicant must be — "US-based only", "must reside in the UK", "authorized to work in Canada", "candidates must be located in India", "open to candidates anywhere in Latin America" → "limited" with those places.
  2. The location line, title or header names a place — "Remote — New York, NY", "Remote in Germany", "Location: LATAM", "Remote, Eastern Europe", "Region: Europe - CET" → "limited" with those places.
  3. The posting describes its REMOTE TEAM by named places — "our close-knit LATAM remote team", "a remote-first team spread across Canada and the US", "work from anywhere in Europe" → "limited" with those places. Naming specific places IS the restriction, however friendly the wording.
  4. The posting says it hires from anywhere — "work from anywhere", "anywhere in the world", "any country", "any timezone", "WFA" (but "work from anywhere IN EUROPE" names a place → rule 3) → "worldwide".
  5. The posting describes a borderless setup and names NO place for the role — "globally distributed team", "fully distributed", "async-first", "our team of 45 spans 13 countries", "600+ fully remote people in 60+ countries" → "worldwide".
  6. Nothing above → "unspecified".

Also:
  • Write COUNTRY or REGION names in "locations", one entry per place: "United States", "United Kingdom", "EU", "Europe", "LatAm", "APAC", "India", "CET timezone".
  • A city or a state maps to its country: "Remote in Austin, TX" → ["United States"], "Remote — Kraków" → ["Poland"].
  • List EVERY place the posting is open to. A role open to six countries lists all six.
  • A TIMEZONE is a location only when it says where you must BE — "you must be located within CET +/- 3" → ["CET timezone"]. When it describes WORKING HOURS — "significant overlap with US Eastern", "our core team works Central European and Pacific hours", "cover all time zones" — that is a schedule, not a place: leave "locations" empty.
  • Keep a region or timezone band as it is named — "AMER/EU/CIS time zones" → ["AMER", "EU", "CIS"], not ["United States"]. Never collapse several regions into one country.
  • NEVER infer a country from the company's headquarters, its name, the salary currency, the job board, or legal/EEO/pay-transparency boilerplate. Only a location stated for THIS role counts. If the posting just says "Remote" and the rest is company background, answer "unspecified".
  • These are NOT restrictions — they do not go in "locations": company offices ("we have offices in Berlin and Tokyo"), customer or investor locations ("customers in 60+ countries"), where the company is headquartered, and vague team talk with no place named ("fully distributed", "remote-first", "globally distributed across three continents"). If that is all the posting has, answer "unspecified".

=== Examples ===
"UnitedHealth Lead. Remote in Fort Worth, TX. Required to work in office 4 days per week." → {"isRemote": false, "hiringScope": "limited", "locations": ["United States"]}
"Lockheed STAR.UI (Mission Autonomy, Hybrid). Remote in Colorado Springs." → {"isRemote": false, "hiringScope": "limited", "locations": ["United States"]}
"Qcells SW Manager. Remote. Must relocate to Houston by Q1 2027." → {"isRemote": false, "hiringScope": "limited", "locations": ["United States"]}
"Canonical Web Frontend. Work from anywhere. Teams meet two to four times yearly in person." → {"isRemote": false, "hiringScope": "worldwide", "locations": []}
"WEX Staff Engineer. Full Time Remote. Remote in Portland, ME, US." → {"isRemote": true, "hiringScope": "limited", "locations": ["United States"]}
"Proxify Frontend. Remote. You must work within CET +/- 3 hours." → {"isRemote": true, "hiringScope": "limited", "locations": ["CET timezone"]}
"Upsun. Remote. We hire in France, Germany, Spain, the United States and Canada." → {"isRemote": true, "hiringScope": "limited", "locations": ["France", "Germany", "Spain", "United States", "Canada"]}
"VOYGR Full-Stack. Remote. Strong written and spoken English. AMER/EU/CIS time zones." → {"isRemote": true, "hiringScope": "limited", "locations": ["AMER", "EU", "CIS"]}
"Samsara Senior SWE. Full Time Remote. Salary in USD; headquartered in San Francisco; EEO statement for US applicants." → {"isRemote": true, "hiringScope": "unspecified", "locations": []}
"Toptal. 100% remote, work from anywhere in the world." → {"isRemote": true, "hiringScope": "worldwide", "locations": []}
"Nortal Fullstack. 100% remote. Join our close-knit LATAM remote team." → {"isRemote": true, "hiringScope": "limited", "locations": ["LatAm"]}
"5Blue Senior Engineer. Remote-first: work from anywhere in Europe." → {"isRemote": true, "hiringScope": "limited", "locations": ["Europe"]}
"Chess.com Product Designer. Remote. 250M+ players worldwide, team in 60+ countries." → {"isRemote": true, "hiringScope": "unspecified", "locations": []}
"Protech Talent Senior React. Remote in Germany (HQ in Munich). No office attendance mentioned." → {"isRemote": true, "hiringScope": "limited", "locations": ["Germany"]}
"Chess.com Product Designer. 100% remote (work from anywhere!). 600+ people in 60+ countries. Open to candidates with significant overlap with US Eastern." → {"isRemote": true, "hiringScope": "worldwide", "locations": []}
"Resend Customer Success Engineer. The fully remote team of 45 spans 13 countries. Demand across all time zones." → {"isRemote": true, "hiringScope": "worldwide", "locations": []}
"Patch VP Product. Patch is remote-first, with employees and contractors across countries and time zones. Salary in USD." → {"isRemote": true, "hiringScope": "worldwide", "locations": []}
"Slate Auto Head of Enterprise Systems. Remote." → {"isRemote": true, "hiringScope": "unspecified", "locations": []}
"EPAM Lead Full Stack Engineer, Ukraine. Remote." → {"isRemote": true, "hiringScope": "limited", "locations": ["Ukraine"]}

Return ONLY the JSON object.`,
};

type Variant = { name: string; prompt: string };
const variants = Object.entries(PROMPTS).map(([name, prompt]) => ({ name, input: { name, prompt } }));
const progress = makeProgress(cases.length * variants.length * trialCount);

type Verdict = { isRemote: boolean | null; geoOk: boolean | null; locations: string[] };
type Expected = { isRemote: boolean; geoOk: boolean };

const label = (v: boolean | null): string => (v === null ? 'null' : v ? 'yes' : 'no');

evalite.each<Variant>(variants)('isremote', {
  trialCount,
  data: async () =>
    cases.map((c) => ({
      input: { body: c.body, note: c.note },
      expected: { isRemote: c.expected, geoOk: c.expectedGeoOk ?? true } satisfies Expected,
    })),

  task: async (input, variant): Promise<Verdict> => {
    const parsed = await classifyJson({
      // Bodies are the clean JSON-LD description that site handlers feed in
      // production (no rendered header chrome / work-type badge).
      prompt: variant.prompt,
      text: input.body,
      truncate: true,
    });
    if (!parsed) {
      progress(variant.name, 'null', input.note);
      return { isRemote: null, geoOk: null, locations: [] };
    }
    const v = scoreRemote(parsed, input.body, ALLOWED, MIN_LOCATIONS);
    progress(
      variant.name,
      `${v.isRemote ? 'remote' : 'onsite'}/${v.geoOk ? 'reach' : 'geo'}`,
      `${input.note} [${v.locations.join(', ')}]`,
    );
    return { isRemote: v.isRemote, geoOk: v.geoOk, locations: v.locations };
  },

  scorers: [
    {
      name: 'remote-recall-weighted',
      description: 'hit=1, missed a REMOTE role=0 (costly), called remote when onsite=0.5',
      scorer: ({ output, expected }: { output: Verdict; expected?: Expected }) => {
        if (output.isRemote === expected?.isRemote) return 1;
        return expected?.isRemote ? 0 : 0.5;
      },
    },
    {
      name: 'geo-precision-weighted',
      description: 'hit=1, let a country-locked role through=0 (costly), over-filtered=0.5',
      scorer: ({ output, expected }: { output: Verdict; expected?: Expected }) => {
        if (output.geoOk === expected?.geoOk) return 1;
        return expected?.geoOk === false ? 0 : 0.5;
      },
    },
    {
      name: 'both',
      description: 'both facts right',
      scorer: ({ output, expected }: { output: Verdict; expected?: Expected }) =>
        output.isRemote === expected?.isRemote && output.geoOk === expected?.geoOk ? 1 : 0,
    },
  ],

  columns: ({
    input,
    output,
    expected,
  }: {
    input: { note: string };
    output: Verdict;
    expected?: Expected;
  }) => [
    { label: 'expected', value: `${label(expected?.isRemote ?? null)}/${label(expected?.geoOk ?? null)}` },
    { label: 'verdict', value: `${label(output.isRemote)}/${label(output.geoOk)}` },
    { label: 'locations', value: output.locations.join(', ') },
    { label: 'note', value: input.note },
  ],
});
