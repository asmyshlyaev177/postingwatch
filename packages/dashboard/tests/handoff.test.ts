import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type { JobDetail } from '#src/api.js';
import {
  encodeHandoff,
  handoffPayloadOf,
  MAX_CHARS,
  type HandoffPayload,
} from '#src/lib/handoff.js';
import { decodeHandoff } from './handoff-decode.js';

// Shared with PostingFit's decoder test: the two repos share the contract, never code.
const fixture = (name: string) =>
  readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
const FIXTURE_JSON = JSON.parse(fixture('handoff-v1.json')) as HandoffPayload;
const FIXTURE_PAYLOAD = fixture('handoff-v1.url').trim();

const JOB: JobDetail = {
  id: 7,
  status: 'passed',
  reason: null,
  site: 'boards.greenhouse.io',
  url: 'https://boards.greenhouse.io/acme/jobs/7',
  urls: ['https://boards.greenhouse.io/acme/jobs/7'],
  title: 'Frontend Engineer — Zürich',
  company: null,
  posted: '2026-10-10',
  locations: null,
  createdAt: 1_000_000,
  classifiedAt: 1_000_000,
  ghost: null,
  blocks: { company: null, website: null, places: [] },
  facts: {
    url: 'https://boards.greenhouse.io/acme/jobs/7',
    site: 'boards.greenhouse.io',
    description: '## About\n\nBuild the editor.',
    text: 'About\nBuild the editor.\nApply',
    location: 'Zürich, Switzerland',
    workTypes: ['hybrid'],
  },
};

const withFacts = (facts: Partial<JobDetail['facts']>): JobDetail => ({
  ...JOB,
  facts: { ...JOB.facts, ...facts },
});

/** The payload of a job that has a body: the tests below build none without one. */
const payloadOf = (job: JobDetail): HandoffPayload => {
  const payload = handoffPayloadOf(job);
  if (!payload) throw new Error('the job has no body to hand off');
  return payload;
};

type HeaderField = Exclude<keyof typeof MAX_CHARS, 'body'>;

const withField = (field: HeaderField, value: string): JobDetail =>
  field === 'location' ? withFacts({ location: value }) : { ...JOB, [field]: value };

const isUrl = (value: string) => URL.canParse(value);
const isHostname = (value: string) => /^[a-z0-9.-]+$/.test(value);
const isAny = () => true;

// PostingFit's schema limits (pipeline/src/handoff.ts), each over twice its length.
const HEADER_CAPS: Array<[HeaderField, number, string, (cut: string) => boolean]> = [
  ['title', 500, 'Head of Frontend ' + 'x'.repeat(1_000), isAny],
  ['company', 500, 'Acme ' + 'y'.repeat(1_000), isAny],
  ['posted', 500, 'Reposted ' + 'z'.repeat(1_000), isAny],
  ['location', 500, 'Zürich, ' + 'é'.repeat(1_000), isAny],
  ['url', 2048, `${JOB.url}/${'path/'.repeat(900)}`, isUrl],
  ['site', 253, `${'sub.'.repeat(130)}example.com`, isHostname],
];

const nullOrUndefinedKeys = (payload: object) =>
  Object.entries(payload)
    .filter(([, value]) => value === null || value === undefined)
    .map(([key]) => key);

describe('the PostingFit hand-off format', () => {
  it('encodes the shared fixture to exactly the shared link payload', async () => {
    expect(await encodeHandoff(FIXTURE_JSON)).toBe(FIXTURE_PAYLOAD);
  });

  it('decodes the shared link payload back to the shared fixture', async () => {
    expect(await decodeHandoff(FIXTURE_PAYLOAD)).toEqual(FIXTURE_JSON);
  });

  it('is base64url without padding', async () => {
    expect(await encodeHandoff(payloadOf(JOB))).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe("a job's hand-off payload", () => {
  it("round-trips the job's fields, version first, with no null or undefined key, and the description alone as the body", async () => {
    const decoded = await decodeHandoff(await encodeHandoff(payloadOf(JOB)));
    expect(decoded).toEqual({
      v: 1,
      url: JOB.url,
      site: JOB.site,
      title: JOB.title,
      posted: JOB.posted,
      location: JOB.facts.location,
      workTypes: JOB.facts.workTypes,
      description: JOB.facts.description,
    });
    expect(nullOrUndefinedKeys(payloadOf(JOB))).toEqual([]);
    expect('company' in decoded).toBe(false);
    expect('text' in decoded).toBe(false);
  });

  it('leaves the description out when it is empty, so the page text carries the body', () => {
    const payload = payloadOf(withFacts({ description: '' }));
    expect('description' in payload).toBe(false);
    expect(payload.text).toBe(JOB.facts.text);
  });

  it('has no payload when both bodies are empty, since PostingFit requires one', () => {
    expect(handoffPayloadOf(withFacts({ description: '', text: '' }))).toBeNull();
  });

  // PostingFit trims a body before requiring one, so a blank body would make the link dead.
  it('sends the page text when the description is only whitespace', () => {
    const payload = payloadOf(withFacts({ description: ' \n\t ' }));
    expect('description' in payload).toBe(false);
    expect(payload.text).toBe(JOB.facts.text);
  });

  it('has no payload when both bodies are only whitespace', () => {
    expect(handoffPayloadOf(withFacts({ description: '  ', text: '\n ' }))).toBeNull();
  });

  it('cuts the description and the page text to 65,536 characters, keeping the start', () => {
    const long = 'é'.repeat(65_536) + 'tail';
    expect(payloadOf(withFacts({ description: long })).description).toBe(long.slice(0, 65_536));
    expect(payloadOf(withFacts({ description: '', text: long })).text).toBe(long.slice(0, 65_536));
  });

  it('keeps a body of exactly 65,536 characters whole', () => {
    const exact = 'a'.repeat(65_536);
    expect(payloadOf(withFacts({ description: exact })).description).toBe(exact);
  });

  it.each(HEADER_CAPS)(
    "cuts %s to PostingFit's %i characters, keeping the start and the field's shape",
    async (field, limit, value, isWellFormed) => {
      expect(value.length).toBeGreaterThan(limit);
      const decoded = await decodeHandoff(await encodeHandoff(payloadOf(withField(field, value))));
      const cut = String(decoded[field]);
      expect(cut).toBe(value.slice(0, limit));
      expect(cut).toHaveLength(limit);
      expect(isWellFormed(cut)).toBe(true);
    },
  );

  it('caps every header field PostingFit limits', () => {
    expect(HEADER_CAPS.map(([field]) => field).sort()).toEqual(
      Object.keys(MAX_CHARS)
        .filter((key) => key !== 'body')
        .sort(),
    );
  });
});
