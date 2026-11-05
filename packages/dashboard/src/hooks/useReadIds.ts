import { useEffect, useMemo, useSyncExternalStore } from 'react';

// Read state is this browser's only: the server never hears which rows were opened.
const READ_KEY = 'postingwatch:read';

// The stored string is the snapshot: React compares it by value, so a render reads no new set.
// Unguarded: blocked storage already throws in main.tsx, before anything renders.
function getStored(): string {
  return localStorage.getItem(READ_KEY) ?? '[]';
}

function idsOf(stored: string): ReadonlySet<number> {
  try {
    return new Set(JSON.parse(stored) as number[]);
  } catch {
    return new Set();
  }
}

/** Calls `onChange` on every write to the read list, from this tab or any other. */
function subscribe(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    // A null key is another tab clearing the whole storage.
    if (event.key === READ_KEY || event.key === null) onChange();
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

/** Cut deep enough that many opens fit again after it, rather than each one trimming a little. */
const DROPPED_WHEN_FULL = 0.4;

type WriteMarks = (ids: readonly number[]) => boolean;

/** Writes the marks, oldest first; false when storage is full. */
const writeMarks: WriteMarks = (ids) => {
  try {
    localStorage.setItem(READ_KEY, JSON.stringify(ids));
    return true;
  } catch {
    return false;
  }
};

/** Drops the oldest marks until the rest fit; false once even the newest alone does not. */
const writeDroppingOldest: WriteMarks = (ids) =>
  writeMarks(ids) ||
  (ids.length > 1 && writeDroppingOldest(ids.slice(Math.ceil(ids.length * DROPPED_WHEN_FULL))));

function markRead(id: number, write: WriteMarks): void {
  const read = idsOf(getStored());
  if (read.has(id)) return;
  // Not written: the row stays unread, as it would after a reload.
  if (!write([...read, id])) return;
  // The browser tells only the other tabs of a write; this one hears its own the same way.
  window.dispatchEvent(new StorageEvent('storage', { key: READ_KEY }));
}

/** Whether the stored marks hold the job now, written by this tab or another. */
export const isJobRead = (id: number): boolean => idsOf(getStored()).has(id);

/** Marks a job read once, as its page would; every tab hears the write. */
export const markJobRead = (id: number): void => markRead(id, writeDroppingOldest);

/**
 * Marks a job read for as long as its page is open, however it was opened: a middle-click or a
 * pasted address fires no click in the list.
 */
export function useMarkRead(id: number): void {
  useEffect(() => {
    markRead(id, writeDroppingOldest);
    // Tabs loading at once drop each other's ids; the dropped one adds its id back, only where it
    // fits, or two pages evicting each other's marks would rewrite the list without end.
    return subscribe(() => markRead(id, writeMarks));
  }, [id]);
}

export function useReadIds(): ReadonlySet<number> {
  const stored = useSyncExternalStore(subscribe, getStored);
  return useMemo(() => idsOf(stored), [stored]);
}
