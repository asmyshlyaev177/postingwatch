import { openDB } from 'idb';
import type { DBSchema, IDBPDatabase } from 'idb';

// A company reposts one opening across many places within a day or two; a week-old copy is
// more likely a new opening under an old title.
export const KEEP_KEYS_MS = 3 * 24 * 60 * 60 * 1000;

const DB_NAME = 'postingwatch';
const STORE = 'sentKeys';

interface SentKeysDb extends DBSchema {
  [STORE]: {
    key: string;
    value: { key: string; sentAt: number };
    indexes: { sentAt: number };
  };
}

let db: Promise<IDBPDatabase<SentKeysDb>> | undefined;

// In the worker's origin: a content script's IndexedDB is LinkedIn's, which its own scripts list.
function openStore(): Promise<IDBPDatabase<SentKeysDb>> {
  db ??= openDB<SentKeysDb>(DB_NAME, 1, {
    upgrade(upgrading) {
      upgrading.createObjectStore(STORE, { keyPath: 'key' }).createIndex('sentAt', 'sentAt');
    },
  });
  return db;
}

/** Records a card key the API took; a later send of the same key starts its days again. */
export async function rememberSentKey(key: string, now = Date.now()): Promise<void> {
  const tx = (await openStore()).transaction(STORE, 'readwrite');
  const expired = IDBKeyRange.upperBound(now - KEEP_KEYS_MS, true);
  for (const old of await tx.store.index('sentAt').getAllKeys(expired)) void tx.store.delete(old);
  void tx.store.put({ key, sentAt: now });
  await tx.done;
}

/** The keys among these the API took in the last days. */
export async function findSentKeys(keys: string[], now = Date.now()): Promise<string[]> {
  const tx = (await openStore()).transaction(STORE);
  const found = await Promise.all(keys.map((key) => tx.store.get(key)));
  return found.flatMap((row) => (row && now - row.sentAt <= KEEP_KEYS_MS ? [row.key] : []));
}
