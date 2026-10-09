/**
 * One question to the model about one posting, asked from the job page: is this a ghost?
 * Checked 2026-10-09 on 20 labelled postings: 18 right, 3.6 s and $0.0009 a call.
 */
import { jsonrepair } from 'jsonrepair';
import { AnswerCutError, askModel } from './llm.js';
import type { JobFacts } from './types.js';

export const MODEL_SAYS = ['ghost', 'real'] as const;
export type ModelSays = (typeof MODEL_SAYS)[number];

export interface ModelCheck {
  says: ModelSays;
  reason: string;
}

// Measured on the labelled set: a reasoning model spends most of its answer thinking, and 7 of
// 20 answers were cut at 400 tokens.
const CHECK_MAX_TOKENS = 1500;
// The live check read this much; a posting's wording tells by then.
const BODY_CHARS = 6000;

export const GHOST_CHECK_PROMPT = `You judge whether a job posting is a "ghost": a listing with no live vacancy behind it. Decide from the text alone.
Signs of a ghost: the poster is a recruitment agency, outsourcer, staffing firm, talent marketplace or job board hiring for an unnamed client ("our client", "on behalf of", "partner company"); the text is a generic template with no team, product or concrete work named; it is a talent pool, pipeline, evergreen or general application; it describes a product or company other than the poster; it contradicts itself on location or seniority; it reads as copied from another listing.
Signs of a real opening: a named employer writing about its own product, team, stack and process; a salary range; a concrete reporting line or team size; specific responsibilities.
A large employer listing the same title for several teams or cities is real.
Answer JSON only: {"ghost": true|false, "reason": "<one sentence>"}`;

const bodyOf = (facts: JobFacts): string => (facts.description || facts.text).slice(0, BODY_CHARS);

export function describePosting(facts: JobFacts): string {
  return [
    `Site: ${facts.site}`,
    `Title: ${facts.title ?? '(none shown)'}`,
    `Company: ${facts.company ?? '(none shown)'}`,
    `Posted: ${facts.posted ?? '(unknown)'}`,
    '',
    bodyOf(facts),
  ].join('\n');
}

function toCheck(raw: string): ModelCheck {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonrepair(raw));
  } catch (err) {
    throw new Error('The model gave no usable answer; try again.', { cause: err });
  }
  const answer = parsed as { ghost?: unknown; reason?: unknown };
  if (typeof answer?.ghost !== 'boolean')
    throw new Error('The model gave no usable answer; try again.');
  return {
    says: answer.ghost ? 'ghost' : 'real',
    reason: typeof answer.reason === 'string' ? answer.reason.trim() : '',
  };
}

export async function askGhostModel(
  facts: JobFacts,
  maxTokens = CHECK_MAX_TOKENS,
): Promise<ModelCheck> {
  try {
    return toCheck(await askModel(GHOST_CHECK_PROMPT, describePosting(facts), { maxTokens }));
  } catch (err) {
    if (err instanceof AnswerCutError && maxTokens === CHECK_MAX_TOKENS) {
      return askGhostModel(facts, maxTokens * 2);
    }
    if (err instanceof AnswerCutError) {
      throw new Error('The model ran long twice; try again.', { cause: err });
    }
    throw err;
  }
}
