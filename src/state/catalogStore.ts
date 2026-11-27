/**
 * Satellite catalog persistence in IndexedDB.
 *
 * localStorage held the whole catalog as one JSON string: every change re-serialised
 * all of it (~25 ms for 11k satellites, on the main thread) and big catalogs hit the
 * ~5–10 MB quota and silently stopped saving. Here each satellite is its own record, so
 * a toggle writes one small record, and there's no practical size limit. The list order
 * (newest imports first) is kept as a separate id array, written only when it changes.
 */

import type { StoredSatellite } from '../types/satellite';

const DB_NAME = 'pointy-speaky';
const DB_VERSION = 1;
const SATS = 'satellites';
const META = 'meta';
const ORDER_KEY = 'order';

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch {
        resolve(null); // e.g. disabled storage
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(SATS)) db.createObjectStore(SATS, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    });
  }
  return dbPromise;
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  });
}

/**
 * The stored catalog in list order, `[]` if nothing is stored yet, or `null` if
 * IndexedDB is unavailable (the caller falls back to localStorage).
 */
export async function loadCatalog(): Promise<unknown[] | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    const tx = db.transaction([SATS, META], 'readonly');
    const allReq = tx.objectStore(SATS).getAll();
    const orderReq = tx.objectStore(META).get(ORDER_KEY);
    await done(tx);
    const records = allReq.result as Array<{ id?: unknown }>;
    const order = Array.isArray(orderReq.result) ? (orderReq.result as string[]) : [];
    const byId = new Map(records.map((r) => [r.id, r]));
    const out: unknown[] = [];
    for (const id of order) {
      const record = byId.get(id);
      if (record) {
        out.push(record);
        byId.delete(id);
      }
    }
    // Records missing from the order array (shouldn't happen) go at the end.
    for (const record of byId.values()) out.push(record);
    return out;
  } catch {
    return null;
  }
}

export interface CatalogChanges {
  puts: StoredSatellite[];
  deletes: string[];
  /** New list order, or null if it didn't change. */
  order: string[] | null;
  /** Clear the store first (initial migration). */
  reset?: boolean;
}

/** Records per transaction; each put structured-clones on the main thread (~9 µs each). */
const WRITE_CHUNK = 1000;

/**
 * Applies changes. Small change sets use one transaction. Big ones (an import of
 * thousands of satellites) are split into chunks with a yield between them, so the
 * cloning (~100 ms for 11k records) doesn't block the main thread in one piece; the
 * order array goes in the last chunk. Resolves false if IndexedDB is unavailable.
 */
export async function writeCatalogChanges(changes: CatalogChanges): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  const { puts, deletes, order, reset } = changes;
  let offset = 0;
  let first = true;
  do {
    const chunk = puts.slice(offset, offset + WRITE_CHUNK);
    offset += chunk.length;
    const last = offset >= puts.length;
    const tx = db.transaction([SATS, META], 'readwrite');
    const sats = tx.objectStore(SATS);
    if (first) {
      if (reset) sats.clear();
      for (const id of deletes) sats.delete(id);
    }
    for (const sat of chunk) sats.put(sat);
    if (last && order) tx.objectStore(META).put(order, ORDER_KEY);
    await done(tx);
    first = false;
    if (!last) await new Promise((resolve) => setTimeout(resolve, 0));
  } while (offset < puts.length);
  return true;
}
