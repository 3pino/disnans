// Files that are not attached yet, put aside in IndexedDB across an update: only their File holds them, and the restore
// data is JSON. The bytes are stored (not the Blob), which every WebView can read back after a restart.

export type FileStash = {
  /** null: not stored */
  put(file: File): Promise<string | null>;
  /** null: not there */
  get(id: string): Promise<ArrayBuffer | null>;
  delete(id: string): Promise<void>;
  /** Drops everything but `ids` (what an update that never came left behind) */
  prune(ids: readonly string[]): Promise<void>;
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

let latest = 0;

export const fileStash: FileStash = {
  async put(file) {
    try {
      const data = await file.arrayBuffer();
      const id = `${Date.now().toString(36)}-${(++latest).toString(36)}`;
      await run('readwrite', (store) => store.put(data, id));
      return id;
    } catch (e) {
      console.warn('update restart: cannot put a file aside', e);
      return null;
    }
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
  async prune(ids) {
    try {
      const all = await run('readonly', (store) => store.getAllKeys());
      for (const id of all) if (!ids.includes(String(id))) await this.delete(String(id));
    } catch (e) {
      console.warn('update restart: cannot drop old files', e);
    }
  },
};
