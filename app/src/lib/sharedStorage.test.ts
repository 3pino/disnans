import { describe, expect, it } from 'vitest';
import {
  createSharedStorage,
  type LegacyStoragePort,
  type SharedFilePort,
  type SharedKey,
} from './sharedStorage';

function legacyStore(seed: Record<string, string> = {}): LegacyStoragePort & { values: Map<string, string> } {
  const values = new Map(Object.entries(seed));
  return {
    values,
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      if (value === null) values.delete(key);
      else values.set(key, value);
    },
  };
}

function fileStore(): SharedFilePort & {
  values: Map<string, string | null>;
  failRead: boolean;
  failWrite: boolean;
  onImport?: (key: SharedKey) => void;
} {
  const values = new Map<string, string | null>();
  const id = (key: SharedKey) => JSON.stringify(key);
  return {
    values,
    failRead: false,
    failWrite: false,
    read(key) {
      if (this.failRead) throw new Error('read failed');
      return Promise.resolve(values.has(id(key)) ? values.get(id(key))! : undefined);
    },
    write(key, value) {
      if (this.failWrite) throw new Error('write failed');
      values.set(id(key), value);
      return Promise.resolve();
    },
    importIfMissing(key, value) {
      this.onImport?.(key);
      // Models the core contract: test and optional write are atomic under its lock.
      if (!values.has(id(key)) && value !== undefined) values.set(id(key), value);
      return Promise.resolve(values.has(id(key)) ? values.get(id(key))! : undefined);
    },
  };
}

const OLD_DRAFT = 'disnans.draft.u1.main';
const SERVER = 'http://example.test:8100/disnans';
const OLD_SERVER = 'http://100.64.0.1:8100/disnans';

const draftKey = (serverUrl: string, userId = 'u1'): SharedKey => ({ kind: 'draft', serverUrl, userId, place: 'main' });
const id = (serverUrl: string, userId = 'u1') => JSON.stringify(draftKey(serverUrl, userId));

describe('createSharedStorage', () => {
  it('browser fallback stays on localStorage and never calls files', async () => {
    const legacy = legacyStore({ [OLD_DRAFT]: 'old draft' });
    const files = fileStore();
    let imported = false;
    files.onImport = () => (imported = true);
    const shared = createSharedStorage({ enabled: false, files, legacy });

    expect(await shared.getDraft(SERVER, 'u1', 'main')).toBe('old draft');
    expect(await shared.setDraft(SERVER, 'u1', 'main', 'new draft')).toEqual({ status: 'legacy-fallback' });
    expect(legacy.values.get(OLD_DRAFT)).toBe('new draft');
    expect(imported).toBe(false);
  });

  it('imports a legacy draft, verifies, then clears the legacy value', async () => {
    const legacy = legacyStore({ [OLD_DRAFT]: 'local draft' });
    const files = fileStore();
    const shared = createSharedStorage({ enabled: true, files, legacy });

    expect(await shared.getDraft(SERVER, 'u1', 'main')).toBe('local draft');
    expect(legacy.values.has(OLD_DRAFT)).toBe(false);
    expect(files.values.get(id(SERVER))).toBe('local draft');
  });

  it('existing file value takes precedence over localStorage', async () => {
    const legacy = legacyStore({ [OLD_DRAFT]: 'stale' });
    const files = fileStore();
    files.values.set(id(SERVER), 'from CLI');
    const shared = createSharedStorage({ enabled: true, files, legacy });

    expect(await shared.getDraft(SERVER, 'u1', 'main')).toBe('from CLI');
    expect(legacy.values.get(OLD_DRAFT)).toBe('stale');
  });

  it('explicit file tombstone wins over legacy value and is not resurrected', async () => {
    const legacy = legacyStore({ [OLD_DRAFT]: 'must not return' });
    const files = fileStore();
    files.values.set(id(SERVER), null);
    const shared = createSharedStorage({ enabled: true, files, legacy });

    expect(await shared.getDraft(SERVER, 'u1', 'main')).toBeNull();
    expect(legacy.values.get(OLD_DRAFT)).toBe('must not return');
  });

  it('a concurrent file save that wins import-if-missing is returned, never overwritten by legacy', async () => {
    const legacy = legacyStore({ [OLD_DRAFT]: 'legacy' });
    const files = fileStore();
    files.onImport = () => files.values.set(id(SERVER), 'newer CLI save');
    const shared = createSharedStorage({ enabled: true, files, legacy });

    expect(await shared.getDraft(SERVER, 'u1', 'main')).toBe('newer CLI save');
    expect(files.values.get(id(SERVER))).toBe('newer CLI save');
    expect(legacy.values.get(OLD_DRAFT)).toBe('legacy');
  });

  /** The address this app used just before, until its draft is taken over */
  const usedBefore = (first: string | null) => {
    let address = first;
    return { address: () => address, taken: () => void (address = null), use: (value: string) => void (address = value) };
  };

  it.each([
    ['the address used before', OLD_SERVER, {}, {}],
    ['the address an earlier version saved in the shared file', null, { [JSON.stringify({ kind: 'server' })]: OLD_SERVER }, {}],
    ['the address an earlier version saved in the WebView', null, {}, { 'disnans.server': OLD_SERVER }],
  ])('carries the draft of %s over to the current address, once', async (_name, before, shared_, local) => {
    const files = fileStore();
    for (const [key, value] of Object.entries(shared_)) files.values.set(key, value as string);
    files.values.set(id(OLD_SERVER), 'typed before');
    const shared = createSharedStorage({ enabled: true, files, legacy: legacyStore(local), previousServer: usedBefore(before) });

    expect(await shared.getDraft(SERVER, 'u1', 'main')).toBe('typed before');
    expect(files.values.get(id(SERVER))).toBe('typed before');
    expect(files.values.get(id(OLD_SERVER))).toBe('typed before');
    // A cleared draft of the current address stays cleared
    await shared.setDraft(SERVER, 'u1', 'main', null);
    expect(await shared.getDraft(SERVER, 'u1', 'main')).toBeNull();
  });

  it('does not bring back an older draft that a later address has cleared', async () => {
    const files = fileStore();
    files.values.set(JSON.stringify({ kind: 'server' }), 'http://oldest.test');
    files.values.set(id('http://oldest.test'), 'sent long ago');
    files.values.set(id(OLD_SERVER), null);
    const shared = createSharedStorage({ enabled: true, files, legacy: legacyStore(), previousServer: usedBefore(OLD_SERVER) });

    expect(await shared.getDraft(SERVER, 'u1', 'main')).toBeNull();
  });

  it('does not show a draft again that was sent from another address in between', async () => {
    const files = fileStore();
    const before = usedBefore(null);
    const shared = createSharedStorage({ enabled: true, files, legacy: legacyStore(), previousServer: before });
    await shared.setDraft(OLD_SERVER, 'u1', 'main', 'typed on A');
    before.use(OLD_SERVER);
    expect(await shared.getDraft(SERVER, 'u1', 'main')).toBe('typed on A');
    // Sent from B, then back to A
    await shared.setDraft(SERVER, 'u1', 'main', null);
    before.use(SERVER);
    expect(await shared.getDraft(OLD_SERVER, 'u1', 'main')).toBeNull();
    // What is typed after the move is kept
    await shared.setDraft(OLD_SERVER, 'u1', 'main', 'typed on A again');
    expect(await shared.getDraft(OLD_SERVER, 'u1', 'main')).toBe('typed on A again');
  });

  it('keeps reading when an old address cannot be read', async () => {
    const files = fileStore();
    const read = files.read.bind(files);
    files.read = (key) => (key.kind === 'server' ? Promise.reject(new Error('broken settings')) : read(key));
    const shared = createSharedStorage({ enabled: true, files, legacy: legacyStore({ [OLD_DRAFT]: 'still here' }) });

    expect(await shared.getDraft(SERVER, 'u1', 'main')).toBe('still here');
  });

  it('files the draft under the canonical address', async () => {
    const files = fileStore();
    const shared = createSharedStorage({ enabled: true, files, legacy: legacyStore() });

    expect(await shared.setDraft('HTTP://HOST:80/disnans/', 'u1', 'main', 'body')).toEqual({ status: 'shared' });
    expect(files.values.get(id('http://host/disnans'))).toBe('body');
  });

  it('retains legacy data and falls back if file import/readback fails', async () => {
    const legacy = legacyStore({ [OLD_DRAFT]: 'safe copy' });
    const files = fileStore();
    files.failRead = true;
    const shared = createSharedStorage({ enabled: true, files, legacy });

    expect(await shared.getDraftWithStatus!(SERVER, 'u1', 'main')).toEqual({ value: 'safe copy', status: 'legacy-fallback' });
    expect(legacy.values.get(OLD_DRAFT)).toBe('safe copy');
  });

  it('does not clear legacy data after write/readback failure', async () => {
    const legacy = legacyStore({ [OLD_DRAFT]: 'backup' });
    const files = fileStore();
    files.failWrite = true;
    const shared = createSharedStorage({ enabled: true, files, legacy });
    expect(await shared.setDraft(SERVER, 'u1', 'main', 'new')).toEqual({ status: 'legacy-fallback' });
    expect(legacy.values.get(OLD_DRAFT)).toBe('new');
  });

  it('does not overwrite a later external save when write readback differs', async () => {
    const legacy = legacyStore({ [OLD_DRAFT]: 'legacy backup' });
    const files = fileStore();
    const originalRead = files.read.bind(files);
    files.read = async (k) => {
      const value = await originalRead(k);
      if (k.kind === 'draft' && value === 'mine') files.values.set(id(SERVER), 'later external save');
      return k.kind === 'draft' ? originalRead(k) : value;
    };
    const shared = createSharedStorage({ enabled: true, files, legacy });
    expect(await shared.setDraft(SERVER, 'u1', 'main', 'mine')).toEqual({ status: 'superseded', value: 'later external save' });

    expect(files.values.get(id(SERVER))).toBe('later external save');
    expect(legacy.values.get(OLD_DRAFT)).toBe('legacy backup');
  });

  it('serializes same-key saves so the later call wins', async () => {
    const files = fileStore();
    let releaseFirst!: () => void;
    const firstWrite = new Promise<void>((resolve) => (releaseFirst = resolve));
    const write = files.write.bind(files);
    let first = true;
    files.write = async (key, value) => {
      if (first) {
        first = false;
        await firstWrite;
      }
      await write(key, value);
    };
    const shared = createSharedStorage({ enabled: true, files, legacy: legacyStore() });

    const firstSave = shared.setDraft(SERVER, 'u1', 'main', 'first');
    const secondSave = shared.setDraft(SERVER, 'u1', 'main', 'second');
    releaseFirst();
    expect(await Promise.all([firstSave, secondSave])).toEqual([{ status: 'shared' }, { status: 'shared' }]);
    expect(await shared.getDraft(SERVER, 'u1', 'main')).toBe('second');
  });

  it('keeps distinct server/user/place drafts isolated', async () => {
    const shared = createSharedStorage({ enabled: true, files: fileStore(), legacy: legacyStore() });
    await shared.setDraft(SERVER, 'u1', 'main', 'main');
    await shared.setDraft(SERVER, 'u1', 'thread:t1', 'thread');
    await shared.setDraft('http://other.test', 'u1', 'main', 'other server');
    await shared.setDraft(SERVER, 'u2', 'main', 'other user');

    expect(await shared.getDraft(SERVER, 'u1', 'main')).toBe('main');
    expect(await shared.getDraft(SERVER, 'u1', 'thread:t1')).toBe('thread');
    expect(await shared.getDraft('http://other.test', 'u1', 'main')).toBe('other server');
    expect(await shared.getDraft(SERVER, 'u2', 'main')).toBe('other user');
  });

  it('stores whitespace-only draft as an explicit tombstone', async () => {
    const files = fileStore();
    const shared = createSharedStorage({ enabled: true, files, legacy: legacyStore() });

    expect(await shared.setDraft(SERVER, 'u1', 'main', '  \n ')).toEqual({ status: 'shared' });
    expect(files.values.get(id(SERVER))).toBeNull();
  });
});
