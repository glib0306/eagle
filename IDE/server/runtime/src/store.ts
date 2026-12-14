// Small persistent key-value store on the device (IndexedDB): the offline database file of each application and user,
// cached application definitions and lists. Works the same in a browser and in the Windows exe.
const DB_NAME = 'eagle-runtime';
const STORE = 'kv';
let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => { dbp = null; reject(r.error || new Error('This device does not allow storing data (IndexedDB)')); };
    });
  }
  return dbp;
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return open().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req.result as T);
    t.onerror = () => reject(t.error || req.error);
    t.onabort = () => reject(t.error || new Error('Storage transaction aborted (device storage full?)'));
  }));
}

export const kvGet = <T = any>(key: string) => tx<T | undefined>('readonly', (s) => s.get(key));
export const kvSet = (key: string, value: any) => tx<IDBValidKey>('readwrite', (s) => s.put(value, key)).then(() => undefined);
export const kvDel = (key: string) => tx<undefined>('readwrite', (s) => s.delete(key)).then(() => undefined);
