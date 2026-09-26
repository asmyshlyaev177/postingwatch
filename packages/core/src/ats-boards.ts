import { getDb } from './db.js';

/**
 * The boards the ATS sweep reads. Kept in the store, not derived from the URL
 * record, because that record is pruned and a board must outlive its postings.
 */
export interface AtsBoard {
  provider: string;
  token: string;
  lastPolledAt: number;
  /** Consecutive definitive 404/410 answers; the fetcher retires a board past its limit. */
  misses: number;
  /** The last ETag, replayed as If-None-Match. */
  etag: string | null;
}

export type AtsBoardKey = Pick<AtsBoard, 'provider' | 'token'>;

interface BoardRow {
  provider: string;
  token: string;
  last_polled_at: number;
  misses: number;
  etag: string | null;
}

const toBoard = (r: BoardRow): AtsBoard => ({
  provider: r.provider,
  token: r.token,
  lastPolledAt: r.last_polled_at,
  misses: r.misses,
  etag: r.etag,
});

export function listBoards(): AtsBoard[] {
  const rows = getDb()
    .prepare(
      'SELECT provider, token, last_polled_at, misses, etag FROM ats_boards ORDER BY provider, token',
    )
    .all() as BoardRow[];
  return rows.map(toBoard);
}

/** Boards not yet on record are added, unread; the rest are left as they are. Returns how many were new. */
export function registerBoards(boards: AtsBoardKey[]): number {
  const db = getDb();
  const insert = db.prepare('INSERT OR IGNORE INTO ats_boards (provider, token) VALUES (?, ?)');
  return db.transaction(() =>
    boards.reduce((added, b) => added + insert.run(b.provider, b.token).changes, 0),
  )();
}

/** How the reads went: each board's record replaces the one on file. */
export function recordPolls(boards: AtsBoard[]): void {
  const db = getDb();
  const upsert = db.prepare(
    `INSERT INTO ats_boards (provider, token, last_polled_at, misses, etag) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(provider, token) DO UPDATE SET
       last_polled_at = excluded.last_polled_at,
       misses = excluded.misses,
       etag = excluded.etag`,
  );
  db.transaction(() => {
    for (const b of boards) upsert.run(b.provider, b.token, b.lastPolledAt, b.misses, b.etag);
  })();
}
