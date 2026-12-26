// Files that are not attached yet, put aside in IndexedDB so that an update can bring them back: only their File holds
// them, and the restore data is JSON. Written as a file is added, not while quitting, which has 3 seconds. The bytes are
// stored (not the Blob), which every WebView can read back after a restart.
import { isTauri } from '../platform';

export type FileStash = {
  /** null: not stored */
  put(file: File): Promise<string | null>;
  /** null: not there */
  get(id: string): Promise<ArrayBuffer | null>;
  delete(id: string): Promise<void>;
  /** `id`, put by an earlier run, is in use by this one */
  claim(id: string): void;
  /** Drops what this run does not use and `keep` does not name (left by earlier runs), the database if that is all */
  prune(keep: readonly string[]): Promise<void>;
};

const DB = 'disnans-update';
const STORE = 'files';

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function open(): Promise<IDBDatabase> {
  const request = indexedDB.open(DB, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE);
  return done(request);
}

/** Runs one request in its own transaction, and resolves once that is committed */
async function run<T>(mode: IDBTransactionMode, ask: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    // The app quits right after: written out, not only handed to the system
    const transaction = db.transaction(STORE, mode, { durability: 'strict' });
    const committed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
    const [result] = await Promise.all([done(ask(transaction.objectStore(STORE))), committed]);
    return result;
  } finally {
    db.close();
  }
}

/** What this run put or claimed: `prune` leaves it */
const inUse = new Set<string>();

export const fileStash: FileStash = {
  async put(file) {
    // Only the apps are updated
    if (!isTauri()) return null;
    try {
      const data = await file.arrayBuffer();
      const id = crypto.randomUUID();
      inUse.add(id);
      await run('readwrite', (store) => store.put(data, id));
      return id;
    } catch (e) {
      console.warn('update restart: cannot put a file aside', e);
      return null;
    }
  },
  claim(id) {
    inUse.add(id);
  },
  async get(id) {
    try {
      return ((await run('readonly', (store) => store.get(id))) as ArrayBuffer | undefined) ?? null;
    } catch (e) {
      console.warn('update restart: cannot read a file that was put aside', e);
      return null;
    }
  },
  async delete(id) {
    try {
      await run('readwrite', (store) => store.delete(id));
    } catch (e) {
      console.warn('update restart: cannot drop a file that was put aside', e);
    }
  },
  async prune(keep) {
    if (!isTauri()) return;
    try {
      const all = (await run('readonly', (store) => store.getAllKeys())).map(String);
      const old = all.filter((id) => !keep.includes(id) && !inUse.has(id));
      // Deleting records does not give the disk space back on every WebView; deleting the database does. A `put` is in
      // `inUse` before it opens the database, and one that opens it after this gets a new one
      if (inUse.size === 0 && old.length === all.length) await done(indexedDB.deleteDatabase(DB));
      else for (const id of old) await this.delete(id);
    } catch (e) {
      console.warn('update restart: cannot drop old files', e);
    }
  },
};
