import { config } from '@postingwatch/core/config';
import { matchesBlacklistedCompany } from '@postingwatch/core/utils';
import type { AtsBoard, AtsBoardKey } from '@postingwatch/api/contract';
import { boardFromUrl, companyFromToken } from './providers.js';

/**
 * Which employer boards to read this run, and what a read does to a board's
 * record. The record itself is the API's (`/api/ats/boards`, the `ats_boards`
 * table), so a board found once outlives its postings in the URL record.
 *
 * Discovery is a by-product of scraping: every ATS job URL any site yields names
 * the board it came from, so the registry grows on its own and the Google sweep
 * becomes a board finder rather than the only harvest.
 */

const keyOf = (b: AtsBoardKey): string => `${b.provider}\x00${b.token}`;

/** Boards named by these URLs, deduped. */
export function harvestBoards(urls: string[]): AtsBoardKey[] {
  const found = new Map<string, AtsBoardKey>();
  for (const url of urls) {
    const board = boardFromUrl(url);
    if (board) found.set(keyOf(board), board);
  }
  return [...found.values()];
}

/**
 * Live boards to read this run, least-recently-read first. `limit` 0 means all,
 * the default — see CLAUDE.md for why a cap is about transfer, not quota.
 */
export function selectDueBoards(boards: AtsBoard[], limit: number, maxMisses: number): AtsBoard[] {
  const live = boards
    .filter((b) => b.misses < maxMisses && !blacklisted(b))
    .sort((a, b) => a.lastPolledAt - b.lastPolledAt);
  return limit > 0 ? live.slice(0, limit) : live;
}

/** Every posting on such a board is dropped after the fact anyway. */
function blacklisted(board: AtsBoard): boolean {
  return (
    matchesBlacklistedCompany(companyFromToken(board.token), config.blacklistedCompanies) !== null
  );
}

export type PollOutcome = 'ok' | 'unchanged' | 'missing' | 'error';

/** A definitive miss counts toward retirement; a network error does not. */
export function applyPollResult(
  board: AtsBoard,
  outcome: PollOutcome,
  now: number,
  etag?: string,
): AtsBoard {
  if (outcome === 'error') return board;
  return {
    ...board,
    lastPolledAt: now,
    misses: outcome === 'missing' ? board.misses + 1 : 0,
    etag: etag ?? board.etag,
  };
}

export { keyOf as boardKey };
