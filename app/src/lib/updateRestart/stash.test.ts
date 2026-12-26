// The copies of files that are not attached yet, on a minimal IndexedDB (jsdom has none)
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../platform', () => ({ isTauri: () => true }));

const files = new Map<string, unknown>();
let full = false;
let dropped = 0;

type Request = { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void };

/** A request that succeeds (or fails) in a later microtask, and then ends its transaction */
function request(run: () => unknown, ended?: { oncomplete?: () => void; onabort?: () => void; error?: unknown }): Request {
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

vi.stubGlobal('indexedDB', {
  deleteDatabase: () =>
    request(() => {
      dropped++;
      files.clear();
    }),
  open: () =>
    request(() => ({
      close() {},
      transaction() {
        const transaction: { oncomplete?: () => void; onabort?: () => void; error?: unknown; objectStore?: () => unknown } = {};
        transaction.objectStore = () => ({
          put: (value: unknown, key: string) =>
            request(() => {
              if (full) throw new Error('QuotaExceededError');
              files.set(key, value);
            }, transaction),
          get: (key: string) => request(() => files.get(key), transaction),
          delete: (key: string) => request(() => void files.delete(key), transaction),
          getAllKeys: () => request(() => [...files.keys()], transaction),
        });
        return transaction;
      },
    })),
});

let stash: (typeof import('./stash'))['fileStash'];
/** Another run of the app, on the same database */
async function restart() {
  vi.resetModules();
  stash = (await import('./stash')).fileStash;
}

beforeEach(async () => {
  files.clear();
  full = false;
  dropped = 0;
  await restart();
});

const picture = () => new File(['picture'], 'a.png');

describe('the files put aside', () => {
  it('are read back by a later run', async () => {
    const id = (await stash.put(picture()))!;
    await restart();
    expect(new TextDecoder().decode((await stash.get(id))!)).toBe('picture');
    await stash.delete(id);
    expect(await stash.get(id)).toBeNull();
  });

  it('says so when one cannot be written', async () => {
    full = true;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await stash.put(picture())).toBeNull();
    expect(files.size).toBe(0);
    vi.restoreAllMocks();
  });

  it('are pruned unless named, claimed or put by this run', async () => {
    const [named, claimed, left] = [(await stash.put(picture()))!, (await stash.put(picture()))!, (await stash.put(picture()))!];
    await restart();
    const mine = (await stash.put(picture()))!;
    stash.claim(claimed);
    await stash.prune([named]);
    expect([...files.keys()].sort()).toEqual([named, claimed, mine].sort());
    expect(files.has(left)).toBe(false);
    expect(dropped).toBe(0);
  });

  it('take the database with them when none is to be kept', async () => {
    await stash.put(picture());
    await restart();
    // One that is named and no longer there does not hold the database
    await stash.prune(['gone']);
    expect(dropped).toBe(1);
    expect(files.size).toBe(0);
  });

  it('keep the database while one of them is named', async () => {
    const id = (await stash.put(picture()))!;
    await restart();
    await stash.prune([id]);
    expect(dropped).toBe(0);
    expect(files.has(id)).toBe(true);
  });
});
