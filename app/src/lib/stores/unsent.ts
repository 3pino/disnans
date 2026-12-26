// What was sent or done in the chat and is not confirmed yet, kept on the device as it changes, so that quitting the
// app, or the system ending it, does not lose it. IndexedDB with strict durability: on disk, not only handed over.
import type { ClientEvent } from '../protocol/ClientEvent';
import type { PendingMessage } from './timeline.svelte';

export type OpEvent = Extract<ClientEvent, { type: 'message.edit' | 'message.delete' | 'reaction.add' | 'reaction.remove' }>;

export type UnsentMessage = Pick<
  PendingMessage,
  'client_id' | 'author_id' | 'body' | 'reply_to' | 'reply_preview' | 'created_at' | 'silent' | 'attachment_ids' | 'sent' | 'failed' | 'unknown'
  | 'cancel_asked'
> & {
  dedup: boolean;
  /** When the user last asked for it to be sent */
  asked_at: number;
};

export type UnsentOp = {
  event: OpEvent;
  /** Edit: the message before the first of the edits still unconfirmed, shown again if this one is given up */
  original: { body: string; edited_at: number | null } | null;
  /** Edit: the bodies of the edits this one replaced, which may have reached the server */
  earlier: string[];
  asked_at: number;
};

export type Unsent = { messages: UnsentMessage[]; ops: UnsentOp[] };

export type UnsentStore = {
  /** What is kept for `owner` (a user's ID). Rejects when it cannot be read: it is not to be replaced then */
  load(owner: string): Promise<Unsent>;
  /** Replaces it. Writes happen in the order of the calls */
  save(owner: string, value: Unsent): void;
};

const DB = 'disnans-unsent';
const STORE = 'unsent';

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Runs one request in its own transaction, and resolves once that is committed */
async function run<T>(mode: IDBTransactionMode, ask: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const open = indexedDB.open(DB, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE);
  const db = await done(open);
  try {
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

const nothing = (): Unsent => ({ messages: [], ops: [] });

/** What was read, taken for what it can be: another version may have written another shape */
function readable(value: unknown): Unsent {
  const { messages, ops } = (value ?? {}) as Partial<Record<keyof Unsent, unknown>>;
  return {
    messages: Array.isArray(messages) ? (messages as Unsent['messages']).filter((m) => typeof m?.client_id === 'string') : [],
    ops: Array.isArray(ops) ? (ops as Unsent['ops']).filter((o) => typeof o?.event?.message_id === 'string') : [],
  };
}
/** The writes, one after another */
let writes: Promise<unknown> = Promise.resolve();

export const unsentStore: UnsentStore = {
  async load(owner) {
    if (typeof indexedDB === 'undefined') return nothing();
    await writes;
    const json = (await run('readonly', (store) => store.get(owner))) as string | undefined;
    if (json === undefined) return nothing();
    try {
      return readable(JSON.parse(json));
    } catch (e) {
      // Never readable again: replaced by what comes next
      console.warn('[chat] cannot read what was not sent', e);
      return nothing();
    }
  },
  save(owner, value) {
    if (typeof indexedDB === 'undefined') return;
    // Taken now: the objects go on changing (and Svelte's proxies cannot be cloned)
    const json = value.messages.length === 0 && value.ops.length === 0 ? null : JSON.stringify(value);
    const ask = (store: IDBObjectStore): IDBRequest<unknown> => (json === null ? store.delete(owner) : store.put(json, owner)) as IDBRequest<unknown>;
    writes = writes.then(() => run('readwrite', ask)).catch((e: unknown) => console.warn('[chat] cannot keep what was not sent', e));
  },
};
