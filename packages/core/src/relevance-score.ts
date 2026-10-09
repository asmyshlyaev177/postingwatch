/**
 * Relevance scoring for MERGED_PROMPT's `area` and `workSplit` facts.
 *
 * The prompt sorts a posting into the areas AREAS defines, for any field — engineering,
 * sales, management — and the policy here is only which labels pass and how much of the
 * duty split they must hold. A user's taxonomy is data; no stack is named in code.
 */
import { normalizeAreaLabel } from './area-lines.js';
import { config } from './config.js';

export interface RelevancePolicy {
  /** The area labels that pass; empty turns the gate off. */
  relevantAreas: string[];
  /** Of the model's 100 duty-split points, how many the relevant areas must hold; 0 disables. */
  minRelevantShare: number;
}

export interface RelevanceScore {
  isRelevant: boolean;
  /** For the logs: the resolved area, with the relevant share when the split was answered. */
  reason: string;
}

const getPolicyFromConfig = (): RelevancePolicy => ({
  relevantAreas: config.relevantAreas,
  minRelevantShare: config.minRelevantShare,
});

/** The relevant areas' points as a share of all points handed out; null without a usable split. */
function getRelevantShare(split: unknown, relevant: Set<string>): number | null {
  if (!split || typeof split !== 'object') return null;
  let total = 0;
  let held = 0;
  for (const [label, points] of Object.entries(split)) {
    const n = Number(points);
    if (!Number.isFinite(n) || n <= 0) continue;
    total += n;
    if (relevant.has(normalizeAreaLabel(label))) held += n;
  }
  return total > 0 ? Math.round((100 * held) / total) : null;
}

/** Scores {area, workSplit}. Every branch is pinned by tests/relevance-score.test.ts. */
export function scoreRelevance(
  parsed: Record<string, unknown>,
  policy: RelevancePolicy = getPolicyFromConfig(),
): RelevanceScore {
  const relevant = new Set(policy.relevantAreas.map(normalizeAreaLabel));
  if (relevant.size === 0) return { isRelevant: true, reason: 'off' };

  // No area is not relevant: a model that could not place the role does not get the benefit.
  const area = normalizeAreaLabel(parsed.area);
  if (!relevant.has(area)) return { isRelevant: false, reason: area || 'unknown' };

  // The split guards the label: a title can put a role in an area its week is spent outside of.
  const share = getRelevantShare(parsed.workSplit, relevant);
  if (share === null) return { isRelevant: true, reason: area };
  const isRelevant = policy.minRelevantShare <= 0 || share >= policy.minRelevantShare;
  return { isRelevant, reason: `${area}[share ${share}]` };
}
