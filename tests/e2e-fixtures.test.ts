/**
 * The e2e boards' postings must read as different postings. Cut from one
 * template they fingerprinted as reposts, the classifier merged them, and the
 * e2e run reported a posting missing minutes in.
 */
import { describe, it, expect } from 'vitest';
import {
  computeDescriptionSimhash,
  computeSimhash,
  hammingDistance,
} from '@postingwatch/core/simhash';
import { config } from '@postingwatch/core/config';
import { description } from './e2e/scenarios/html.js';
import type { Posting } from './e2e/scenarios/html.js';
import { ARC_POSTINGS } from './e2e/scenarios/arc.js';
import { CLOSED_FORM, FORM_POSTINGS } from './e2e/scenarios/apply-forms.js';
import { ASHBY_POSTINGS } from './e2e/scenarios/ashby.js';
import { ABOUT_THE_ROLE, CAREERS_BANNER } from './e2e/scenarios/careers-site.js';
import { COPIED_POSTING } from './e2e/scenarios/copies.js';
import { driftPostings } from './e2e/scenarios/drift.js';
import { INDEED_SEARCHES } from './e2e/scenarios/indeed.js';
import { GOOGLE_RESULTS } from './e2e/scenarios/google.js';
import * as pitfalls from './e2e/scenarios/pitfalls.js';
import * as botWalls from './e2e/scenarios/bot-walls.js';
import { REMOTEFIRSTJOBS_POSTINGS } from './e2e/scenarios/remotefirstjobs.js';
import {
  ZIPRECRUITER_POSTINGS,
  ZIPRECRUITER_SIDEBAR_POSTING,
} from './e2e/scenarios/ziprecruiter.js';

const postings: Posting[] = [
  ...ARC_POSTINGS,
  ...Object.values(ASHBY_POSTINGS),
  ...Object.values(FORM_POSTINGS),
  CLOSED_FORM,
  COPIED_POSTING,
  // The three batches the markup-drift test lists.
  ...[0, 1, 2].flatMap(driftPostings),
  ...INDEED_SEARCHES.alpha,
  ...INDEED_SEARCHES.beta,
  ...GOOGLE_RESULTS,
  ...Object.values(pitfalls.INTERSTITIAL_POSTINGS),
  pitfalls.WALLED_POSTING,
  pitfalls.REDIRECTED_POSTING,
  pitfalls.REPOSTED_POSTING,
  ...pitfalls.CAPPED_POSTINGS,
  ...pitfalls.LATE_LIST_POSTINGS,
  ...pitfalls.STALLED_SCRIPT_POSTINGS,
  pitfalls.PLAIN_TEXT_POSTING,
  ...Object.values(botWalls.BLOCKED_POSTINGS),
  ...Object.values(botWalls.VERIFY_POSTINGS),
  botWalls.CAPTCHA_FORM_POSTING,
  ...Object.values(ZIPRECRUITER_POSTINGS),
  ...Object.values(REMOTEFIRSTJOBS_POSTINGS),
  ZIPRECRUITER_SIDEBAR_POSTING,
];

// What the classifier fingerprints: the title, then the parsed description.
const fingerprint = (p: Posting) => computeSimhash(`${p.title}\n${description(p)}`);
// The careers page's title is its banner <h1> and its description the JSON-LD paragraph.
const careersPrint = computeDescriptionSimhash(CAREERS_BANNER, ABOUT_THE_ROLE);

describe('e2e fixture postings', () => {
  it('sit well past the merge distance from one another', () => {
    const prints = [...postings.map(fingerprint), careersPrint];
    let closest = Infinity;
    for (let i = 0; i < prints.length; i++) {
      for (let j = i + 1; j < prints.length; j++) {
        closest = Math.min(closest, hammingDistance(prints[i], prints[j]));
      }
    }
    expect(closest).toBeGreaterThan(config.simhashThreshold * 1.5);
  });

  it('read the same on every call, so a repost fingerprints as one', () => {
    const p = pitfalls.REPOSTED_POSTING;
    expect(fingerprint(p)).toBe(fingerprint({ ...p }));
  });

  it('carry enough text to count as a loaded page', () => {
    for (const p of postings)
      expect(description(p).length).toBeGreaterThan(config.relevanceMinChars);
  });
});
