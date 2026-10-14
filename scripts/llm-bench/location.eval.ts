/**
 * Bench for the location → country fallback, over two prompt styles (default / xml). The
 * gazetteer runs first in production and the model only where it finds nothing, so the cases
 * that matter are the ones whose `offline` column is empty.
 *
 *   pnpm eval:location                               # production's model
 *   EVAL_MODEL=vendor/model pnpm eval:location
 *
 * Keep these prompts in sync with LOCATION_COUNTRY_PROMPT in src/llm.ts.
 * Output JSON contract: {"countryCode":"XX"} or {"countryCode":null}.
 */
import { jsonrepair } from 'jsonrepair';
import { evalite } from 'evalite';
import { resolveLocationCountries } from '@postingwatch/core/location/country-resolve';
import { loadCases, makeProgress, runPrompt, trialCount } from './eval-harness.js';

interface Case {
  location: string;
  expected: string | null;
  note: string;
}

const cases = loadCases<Case>('location-cases.json');

const LOCATION_PROMPT = `You map a job's location text to a country.
Return the ISO 3166-1 alpha-2 country code (two uppercase letters) of the country the location is in.
If the text names only a region, state, province, or city, return the country that contains it.
If it is fully remote with no country, or you cannot tell, return null.

Respond ONLY with JSON: {"countryCode":"XX"} or {"countryCode":null}.

Examples:
  "Hinjawadi, Pune, Mahārāshtra, IND" -> {"countryCode":"IN"}
  "Bengaluru, KA" -> {"countryCode":"IN"}
  "Kraków, Lesser Poland" -> {"countryCode":"PL"}
  "Remote - US" -> {"countryCode":"US"}
  "Fully remote" -> {"countryCode":null}`;

const LOCATION_PROMPT_XML = `<task>
Map a job's location text to a country. Return the ISO 3166-1 alpha-2 country code (two uppercase letters) of the country the location is in.
</task>

<rules>
- If the text names only a region, state, province, or city WITHIN ONE country, return that country.
- A multi-country region or trade bloc (EMEA, APAC, LATAM, EU, MENA, Nordics, "Europe", "Worldwide") is NOT a single country → null.
- If it is fully remote with no country, or you cannot tell, return null.
</rules>

<output_format>
Respond ONLY with JSON: {"countryCode":"XX"} or {"countryCode":null}.
</output_format>

<examples>
<example location="Hinjawadi, Pune, Mahārāshtra, IND">{"countryCode":"IN"}</example>
<example location="Bengaluru, KA">{"countryCode":"IN"}</example>
<example location="Kraków, Lesser Poland">{"countryCode":"PL"}</example>
<example location="Remote - US">{"countryCode":"US"}</example>
<example location="Remote - EMEA">{"countryCode":null}</example>
<example location="APAC (remote)">{"countryCode":null}</example>
<example location="Fully remote">{"countryCode":null}</example>
</examples>`;

type Variant = { name: string; prompt: string };
const variants: Array<{ name: string; input: Variant }> = [
  { name: 'default', input: { name: 'default', prompt: LOCATION_PROMPT } },
  { name: 'xml', input: { name: 'xml', prompt: LOCATION_PROMPT_XML } },
];
const progress = makeProgress(cases.length * variants.length * trialCount);

function offlineCode(location: string): string | null {
  const offline = [...resolveLocationCountries(location)];
  return offline.length === 1 ? offline[0] : offline.length > 1 ? offline.join('|') : null;
}

async function llmCode(prompt: string, location: string): Promise<string | null> {
  const content = await runPrompt(prompt, location);
  try {
    const raw = String((JSON.parse(jsonrepair(content)) as Record<string, unknown>).countryCode ?? '')
      .trim()
      .toUpperCase();
    return /^[A-Z]{2}$/.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

type Output = { code: string | null; offline: string | null };

evalite.each<Variant>(variants)('location', {
  trialCount,
  data: async () =>
    cases.map((c) => ({ input: { location: c.location, note: c.note }, expected: c.expected })),

  task: async (input, variant): Promise<Output> => {
    const code = await llmCode(variant.prompt, input.location);
    progress(variant.name, code ?? '—', input.location);
    return { code, offline: offlineCode(input.location) };
  },

  // The LLM's raw accuracy on every case. In production it only runs where
  // `offline` is empty — eyeball that column (or filter the --outputPath JSON).
  scorers: [{ name: 'llm-accuracy', scorer: ({ output, expected }) => (output.code === expected ? 1 : 0) }],
  columns: ({ input, output, expected }) => [
    { label: 'expected', value: expected ?? 'null' },
    { label: 'offline', value: output.offline ?? '—' },
    { label: 'llm', value: output.code ?? '—' },
    { label: 'location', value: input.location },
  ],
});
