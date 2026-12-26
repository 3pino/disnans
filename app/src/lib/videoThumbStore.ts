// Video thumbnails kept on the device (IndexedDB), so that a video is read once. A video that no picture could be made
// of is remembered too, so that it is not read again each time the app starts.

/** A picture, or when it was found that none can be made */
export type StoredThumb = { picture: Blob } | { failedAt: number };

export type ThumbStore = {
  get(key: string): Promise<StoredThumb | undefined>;
  put(key: string, value: StoredThumb): Promise<void>;
};

const DB = 'disnans-video-thumbs';
const STORE = 'thumbs';
/** Entries kept; the oldest are removed first (a picture is some tens of kilobytes) */
export const STORE_MAX = 500;

// The picture is kept as bytes and a type: not every WebView keeps a Blob in IndexedDB
type Row = { bytes?: ArrayBuffer; type?: string; failedAt?: number; at: number };

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, ask: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  const open = indexedDB.open(DB, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE).createIndex('at', 'at');
  const db = await done(open);
  try {
    const transaction = db.transaction(STORE, mode);
    const committed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
    const [result] = await Promise.all([ask(transaction.objectStore(STORE)), committed]);
    return result;
  } finally {
    db.close();
  }
}

/** Removes the oldest entries above STORE_MAX (in the transaction of the caller) */
function trim(store: IDBObjectStore): Promise<void> {
  return new Promise((resolve, reject) => {
    const count = store.count();
    count.onerror = () => reject(count.error);
    count.onsuccess = () => {
      let over = count.result - STORE_MAX;
      if (over <= 0) return resolve();
      const oldest = store.index('at').openKeyCursor();
      oldest.onerror = () => reject(oldest.error);
      oldest.onsuccess = () => {
        const cursor = oldest.result;
        if (!cursor || over <= 0) return resolve();
        over--;
        store.delete(cursor.primaryKey);
        cursor.continue();
      };
    };
  });
}

/** Never rejects: without the store a thumbnail is only made again */
export const thumbStore: ThumbStore = {
  async get(key) {
    if (typeof indexedDB === 'undefined') return undefined;
    try {
      const row = (await run('readonly', (store) => done(store.get(key)))) as Row | undefined;
      if (row?.bytes) return { picture: new Blob([row.bytes], { type: row.type }) };
      return row?.failedAt ? { failedAt: row.failedAt } : undefined;
    } catch (e) {
      console.warn('[video] cannot read a kept thumbnail', e);
      return undefined;
    }
  },
  async put(key, value) {
    if (typeof indexedDB === 'undefined') return;
    try {
      const row: Row =
        'picture' in value
          ? { bytes: await value.picture.arrayBuffer(), type: value.picture.type, at: Date.now() }
          : { failedAt: value.failedAt, at: Date.now() };
      await run('readwrite', async (store) => {
        await done(store.put(row, key));
        await trim(store);
      });
    } catch (e) {
      console.warn('[video] cannot keep a thumbnail', e);
    }
  },
};
