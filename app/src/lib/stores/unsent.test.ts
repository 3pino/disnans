// What is not confirmed is kept on the device, on a minimal IndexedDB (node has none)
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Unsent, UnsentStore } from './unsent';

const records = new Map<string, unknown>();
let durability: unknown[] = [];
let full = false;

type Request = { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void };
type Transaction = { oncomplete?: () => void; onabort?: () => void; error?: unknown };

/** A request that succeeds (or fails) in a later microtask, and then ends its transaction */
function request(run: () => unknown, ended?: Transaction): Request {
  const r: Request = {};
  queueMicrotask(() => {
    try {
      r.result = run();
      r.onsuccess?.();
      ended?.oncomplete?.();
    } catch (e) {
      r.error = e;
      if (ended) ended.error = e;
      r.onerror?.();
      ended?.onabort?.();
    }
  });
  return r;
}

const indexedDB = {
  open: () =>
    request(() => ({
      close() {},
      createObjectStore() {},
      transaction(_store: string, _mode: string, options: { durability: string }) {
        durability.push(options.durability);
        const transaction: Transaction & { objectStore(): unknown } = {
          objectStore: () => ({
            get: (key: string) => request(() => records.get(key), transaction),
            delete: (key: string) => request(() => void records.delete(key), transaction),
            put: (value: unknown, key: string) =>
              request(() => {
                if (full) throw new Error('full');
                records.set(key, value);
              }, transaction),
          }),
        };
        return transaction;
      },
    })),
};

let store: UnsentStore;

const kept = (body: string): Unsent => ({
  messages: [
    {
      client_id: 'c1', author_id: 'me', body, reply_to: null, reply_preview: null, created_at: 1, silent: false, attachment_ids: [],
      sent: true, failed: false, unknown: false, dedup: true, asked_at: 1,
    },
  ],
  ops: [],
});

/** The writes still under way */
const written = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  records.clear();
  durability = [];
  full = false;
  vi.stubGlobal('indexedDB', indexedDB);
  vi.resetModules();
  store = (await import('./unsent')).unsentStore;
});

describe('what is kept on the device', () => {
  it('is read back as it was when saved, on disk before the write ends', async () => {
    const value = kept('a');
    store.save('owner', value);
    // What is saved is what it was at the call
    value.messages[0].body = 'changed since';
    expect(await store.load('owner')).toEqual(kept('a'));
    expect(durability[0]).toBe('strict');
    expect(await store.load('another')).toEqual({ messages: [], ops: [] });
  });

  it('is replaced in the order saved, and removed once nothing is left', async () => {
    store.save('owner', kept('a'));
    store.save('owner', kept('b'));
    expect(await store.load('owner')).toEqual(kept('b'));
    store.save('owner', { messages: [], ops: [] });
    await written();
    expect(records.size).toBe(0);
  });

  it('goes on being written after a write that failed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    full = true;
    store.save('owner', kept('a'));
    await written();
    full = false;
    store.save('owner', kept('b'));
    expect(await store.load('owner')).toEqual(kept('b'));
  });

  it('takes what has another shape for nothing', async () => {
    for (const json of ['{}', 'null', '[]', '{"messages":{},"ops":1}', '{"messages":[null,{}],"ops":[{"event":null}]}']) {
      records.set('owner', json);
      expect(await store.load('owner')).toEqual({ messages: [], ops: [] });
    }
  });

  it('says when it cannot be read, so that it is not replaced', async () => {
    store.save('owner', kept('a'));
    await written();
    vi.stubGlobal('indexedDB', {
      open: () =>
        request(() => {
          throw new Error('unreadable');
        }),
    });
    await expect(store.load('owner')).rejects.toThrow('unreadable');
  });

  it('is nothing where there is no IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined);
    store.save('owner', kept('a'));
    expect(await store.load('owner')).toEqual({ messages: [], ops: [] });
  });
});
