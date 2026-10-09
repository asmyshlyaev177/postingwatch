import { describe, it, expect } from 'vitest';
import { scoreRelevance } from '#src/relevance-score.js';

// The merged bench (scripts/llm-bench/merged.eval.ts) measures whether the model sorts a
// posting into the right area; these tests pin what the policy does with the facts once
// extracted, for any taxonomy a user configures, without a model.

const FRONTEND = { relevantAreas: ['frontend', 'fullstack'], minRelevantShare: 50 };
const SALES = { relevantAreas: ['sales', 'customer success'], minRelevantShare: 50 };

describe('scoreRelevance', () => {
  describe('area gate', () => {
    it('keeps a posting whose area is one the applicant wants', () => {
      expect(scoreRelevance({ area: 'frontend' }, FRONTEND)).toEqual({
        isRelevant: true,
        reason: 'frontend',
      });
      expect(scoreRelevance({ area: 'sales' }, SALES).isRelevant).toBe(true);
    });

    it('drops every other area, whatever the taxonomy', () => {
      for (const area of ['backend', 'mobile', 'devops', 'qa', 'sales', 'management']) {
        expect(scoreRelevance({ area }, FRONTEND), area).toEqual({
          isRelevant: false,
          reason: area,
        });
      }
      expect(scoreRelevance({ area: 'frontend' }, SALES).isRelevant).toBe(false);
    });

    it('reads the label as the model may echo it: any case, stray spaces', () => {
      expect(scoreRelevance({ area: ' Frontend ' }, FRONTEND).isRelevant).toBe(true);
      expect(scoreRelevance({ area: 'Customer  Success' }, SALES).isRelevant).toBe(true);
    });

    it('drops an unknown or blank area rather than guessing', () => {
      expect(scoreRelevance({ area: '' }, FRONTEND)).toEqual({
        isRelevant: false,
        reason: 'unknown',
      });
      expect(scoreRelevance({}, FRONTEND).isRelevant).toBe(false);
      expect(scoreRelevance({ area: 'other' }, FRONTEND).isRelevant).toBe(false);
    });

    it('is off, keeping everything, while no area is marked relevant', () => {
      const off = { relevantAreas: [], minRelevantShare: 50 };
      expect(scoreRelevance({ area: 'devops' }, off)).toEqual({ isRelevant: true, reason: 'off' });
      expect(scoreRelevance({}, off).isRelevant).toBe(true);
    });
  });

  describe('the duty split, so a title cannot carry a posting whose week is elsewhere', () => {
    const infraHeavy = {
      area: 'fullstack',
      workSplit: { frontend: 30, fullstack: 20, backend: 10, devops: 40 },
    };

    it('drops a relevant area whose relevant share is under the minimum', () => {
      expect(scoreRelevance(infraHeavy, { ...FRONTEND, minRelevantShare: 60 })).toEqual({
        isRelevant: false,
        reason: 'fullstack[share 50]',
      });
    });

    it('keeps it at the minimum and above', () => {
      expect(scoreRelevance(infraHeavy, FRONTEND)).toEqual({
        isRelevant: true,
        reason: 'fullstack[share 50]',
      });
    });

    it('reads the points as a share of what the model handed out, not raw', () => {
      const lopsided = { area: 'sales', workSplit: { sales: 60, support: 60, other: 0 } };
      expect(scoreRelevance(lopsided, SALES).reason).toBe('sales[share 50]');
      expect(scoreRelevance(lopsided, { ...SALES, minRelevantShare: 51 }).isRelevant).toBe(false);
    });

    it('matches split keys the way it matches the area', () => {
      const split = { area: 'sales', workSplit: { 'Customer Success': 70, Support: 30 } };
      expect(scoreRelevance(split, SALES).reason).toBe('sales[share 70]');
    });

    it('leaves the gate untouched without a split, with an empty one, or at minimum 0', () => {
      expect(scoreRelevance({ area: 'fullstack' }, FRONTEND)).toEqual({
        isRelevant: true,
        reason: 'fullstack',
      });
      expect(scoreRelevance({ area: 'fullstack', workSplit: {} }, FRONTEND).isRelevant).toBe(true);
      expect(scoreRelevance({ area: 'fullstack', workSplit: 'n/a' }, FRONTEND).isRelevant).toBe(
        true,
      );
      expect(scoreRelevance(infraHeavy, { ...FRONTEND, minRelevantShare: 0 }).isRelevant).toBe(
        true,
      );
    });

    it('never rescues an area outside the relevant set', () => {
      const uiHeavyDevops = { area: 'devops', workSplit: { frontend: 90, devops: 10 } };
      expect(scoreRelevance(uiHeavyDevops, FRONTEND).isRelevant).toBe(false);
    });
  });
});
