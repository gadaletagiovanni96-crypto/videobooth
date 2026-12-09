/**
 * Archivio locale nel browser (IndexedDB): eventi, grafiche, musica e video
 * restano sul dispositivo anche senza internet e dopo la chiusura della pagina.
 */
const DB_NAME = 'videobooth';
const VERSION = 1;
const STORES = ['kv', 'events', 'assets', 'takes', 'pending'];
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, s === 'kv' ? undefined : { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const res = fn(t.objectStore(store));
    t.oncomplete = () => resolve(res instanceof IDBRequest ? res.result : res);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transazione annullata (spazio esaurito?)'));
  });
}

export const idb = {
  get: (store, key) => tx(store, 'readonly', (s) => s.get(key)),
  all: (store) => tx(store, 'readonly', (s) => s.getAll()),
  put: (store, value, key) => tx(store, 'readwrite', (s) => (key === undefined ? s.put(value) : s.put(value, key))),
  del: (store, key) => tx(store, 'readwrite', (s) => s.delete(key)),
};

/** Chiede al browser di non cancellare i dati in automatico (importante su iPad/iPhone) */
export async function persistStorage() {
  try { return (await navigator.storage?.persisted?.()) || (await navigator.storage?.persist?.()); } catch { return false; }
}

export async function storageInfo() {
  try { const e = await navigator.storage.estimate(); return { used: e.usage || 0, quota: e.quota || 0 }; } catch { return null; }
}
