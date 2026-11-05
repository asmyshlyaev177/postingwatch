import { describe, it, expect } from 'vitest';
import type { GhostAssessment } from '@postingwatch/api/contract';
import { EMPTY_STATS, tallySend } from '#src/scripts/shared.js';

const GHOST: GhostAssessment = { verdict: 'ghost', signals: [{ id: 'stale', detail: '45 days' }] };
const CLEAR: GhostAssessment = { verdict: 'clear', signals: [] };

describe('tallySend', () => {
  it('counts each answer, and the likely ghosts among them whether new or known', () => {
    let stats = { ...EMPTY_STATS };
    stats = { ...stats, ...tallySend(stats, { status: 'queued', id: 1, ghost: GHOST }) };
    stats = { ...stats, ...tallySend(stats, { status: 'queued', id: 2, ghost: CLEAR }) };
    stats = {
      ...stats,
      ...tallySend(stats, { status: 'known', id: 1, ghost: GHOST, jobStatus: 'passed' }),
    };
    stats = {
      ...stats,
      ...tallySend(stats, { status: 'known', id: null, ghost: null, jobStatus: null }),
    };
    expect(stats).toMatchObject({ sent: 4, queued: 2, known: 2, ghost: 2 });
  });
});
