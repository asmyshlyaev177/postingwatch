/**
 * Deterministic regex pre-filter for the specific bug found in the
 * eligibility LLM classifier: postings that say "unable to consider
 * applicants outside <Country>" (an absolute geographic exclusion) got
 * scored FALSE by every prompt variant that didn't also regress false
 * positives elsewhere (see eligibility.eval.ts comments for the full
 * writeup). This is a candidate pre-filter to run BEFORE/alongside
 * classifyJobEligibility: if it fires, short-circuit to
 * requiresGovEligibility=true without waiting on the LLM at all for this
 * one narrow, high-precision phrasing. Deterministic — no run-to-run noise,
 * so a run against the full fixture set is the actual result, not a sample.
 *
 *   tsx scripts/llm-bench/regex-check.ts
 */
import fs from 'node:fs';
import path from 'node:path';

interface Case {
  url: string;
  body: string;
  expected: boolean;
  note: string;
}

const cases: Case[] = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures/eligibility-cases.json'), 'utf8'),
);

// Matches, within one sentence (bounded by punctuation), an "unable/cannot/
// won't ... consider ... applicants/candidates ... outside" pattern.
// Deliberately narrow: this targets ONLY the specific "outside <Country>"
// geographic-exclusion phrasing, not "no visa sponsorship" or "authorized to
// work in <Country>" boilerplate — those stay the LLM's job.
const OUTSIDE_EXCLUSION_FORWARD_RE =
  /\b(?:unable|not able|cannot|can't|won't|will not)\b[^.!?]{0,60}\bconsider\b[^.!?]{0,60}\b(?:applicants?|candidates?|applications?)\b[^.!?]{0,60}\boutside\b/i;

// Same idea, reversed clause order: "applicants/candidates outside <Country>
// will not/cannot be considered". Manual paraphrase testing found the
// forward-only pattern misses this common construction entirely.
const OUTSIDE_EXCLUSION_REVERSE_RE =
  /\b(?:applicants?|candidates?|applications?)\b[^.!?]{0,60}\boutside\b[^.!?]{0,60}\b(?:will not|won't|cannot|can't|are not|aren't|is not|isn't)\b[^.!?]{0,40}\bconsidered\b/i;

function detectOutsideExclusion(text: string): RegExpMatchArray | null {
  return text.match(OUTSIDE_EXCLUSION_FORWARD_RE) ?? text.match(OUTSIDE_EXCLUSION_REVERSE_RE);
}

let truePositives = 0;
let falsePositives = 0;
let falseNegativesOnTarget = 0;

console.log('Case-by-case:\n');
for (const c of cases) {
  const match = detectOutsideExclusion(c.body);
  const fired = match !== null;
  const isTargetCase = c.note.includes('Synanetics');

  let verdict: string;
  if (fired && c.expected) {
    verdict = 'TP (correct fire)';
    truePositives++;
  } else if (fired && !c.expected) {
    verdict = 'FP !! (wrongly fired on a global posting)';
    falsePositives++;
  } else if (!fired && isTargetCase) {
    verdict = 'MISS (target case, regex did not fire)';
    falseNegativesOnTarget++;
  } else {
    verdict = fired ? 'fired' : '-';
  }

  console.log(
    `  [${fired ? 'FIRE' : '    '}] expected=${c.expected ? 'TRUE ' : 'FALSE'}  ${verdict.padEnd(40)}  ${c.note.slice(0, 55)}`,
  );
  if (fired) console.log(`         matched: "${match![0]}"`);
}

console.log(
  `\nSummary: ${truePositives} true positives, ${falsePositives} false positives, target-case miss: ${falseNegativesOnTarget > 0}`,
);
