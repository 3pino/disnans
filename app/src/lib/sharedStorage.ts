import { canonicalServerUrl, normalizeServerUrl } from './config';
import { getItem, setItem } from '@3pino/app-kit-web/core/storage';
import { AppError } from './errors';

/** Core file key: implementations must encode IDs safely rather than use them as raw paths. */
export type SharedKey =
  /** The server address an earlier version saved. Read only: the address now comes from Pinohub */
  | { kind: 'server' }
  | { kind: 'draft'; serverUrl: string; userId: string; place: string };

/** undefined means absent; null is an explicit clear (tombstone). */
export type SharedValue = string | null | undefined;

/**
 * Async shared-file port. `write` must be an atomic per-key update. `importIfMissing`
 * must check and optionally create while holding the same inter-process lock as writes.
 * It returns the authoritative value (including an existing tombstone); undefined means
 * the key is still absent. The core must preserve later external saves on readback mismatch.
 */
export interface SharedFilePort {
  read(key: SharedKey): Promise<SharedValue>;
  write(key: SharedKey, value: string | null): Promise<void>;
  importIfMissing(key: SharedKey, value: SharedValue): Promise<SharedValue>;
}

/** Legacy WebView storage port, kept injectable for tests and platform fallback. */
export interface LegacyStoragePort {
  get(key: string): string | null;
  set(key: string, value: string | null): void;
}

export type SharedStorageOptions = {
  /** false for browser development: use the existing localStorage only */
  enabled: boolean;
  files: SharedFilePort;
  legacy?: LegacyStoragePort;
  /** The server address used before the current one (null: none) */
  previousServer?: { address: () => string | null; taken: () => void };
};

/** `legacy-fallback` is not shared success: the value is only kept in this WebView. */
export type SaveResult =
  | { status: 'shared' }
  | { status: 'legacy-fallback' }
  | { status: 'superseded'; value: string | null };

export type SharedReadResult = { value: string | null; status: 'shared' | 'legacy-fallback' };

export type SharedStorage = {
  /** Read/save one draft. place is `main`. */
  getDraft(serverUrl: string, userId: string, place: string): Promise<string | null>;
  /** Optional for older injected ports; desktop adapters expose read failures separately from an empty draft. */
  getDraftWithStatus?(serverUrl: string, userId: string, place: string): Promise<SharedReadResult>;
  /** Whitespace-only bodies are saved as an explicit clear. */
  setDraft(serverUrl: string, userId: string, place: string, value: string | null): Promise<SaveResult>;
};

type DraftKey = Extract<SharedKey, { kind: 'draft' }>;

const SERVER_LEGACY_KEY = 'disnans.server';
const DRAFT_PREFIX = 'disnans.draft.';

const localStoragePort: LegacyStoragePort = {
  get: (key) => getItem(key),
  set: (key, value) => setItem(key, value),
};

function canonicalServer(value: string): string {
  try {
    return canonicalServerUrl(value);
  } catch {
    // Keep an invalid old value as it was written; Tauri IPC validates it.
    const normalized = normalizeServerUrl(value);
    try {
      // Some invalid old values normalize to a valid HTTP URL used by browser URL resolution.
      return canonicalServerUrl(normalized);
    } catch {
      return normalized;
    }
  }
}

/** A user ID is issued by one server, so the key of a draft in the WebView needs no server */
function draftLegacyKey(userId: string, place: string): string {
  return `${DRAFT_PREFIX}${userId}.${place}`;
}

function keyId(key: DraftKey): string {
  return JSON.stringify([key.serverUrl, key.userId, key.place]);
}

/**
 * Boundary adapter for Tauri/core shared storage. The host must await saves and
 * inspect SaveResult rather than treating a legacy-only fallback as shared success.
 */
export function createSharedStorage(options: SharedStorageOptions): SharedStorage {
  const legacy = options.legacy ?? localStoragePort;
  const queues = new Map<string, Promise<void>>();

  function serial<T>(key: DraftKey, work: () => Promise<T>): Promise<T> {
    const id = keyId(key);
    const previous = queues.get(id) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(work);
    const settled = result.then(() => undefined, () => undefined);
    queues.set(id, settled);
    void settled.then(() => {
      if (queues.get(id) === settled) queues.delete(id);
    });
    return result;
  }

  function legacyValue(key: DraftKey): string | null {
    try {
      return legacy.get(draftLegacyKey(key.userId, key.place));
    } catch {
      return null;
    }
  }

  function clearLegacy(key: DraftKey): void {
    try {
      legacy.set(draftLegacyKey(key.userId, key.place), null);
    } catch {
      // The verified shared value is authoritative; failed cleanup only retains a stale backup.
    }
  }

  /**
   * Drafts are filed by server address. When the address has changed since this app last used it, the record of the
   * address used just before is the newest one: it replaces the one here, a clear included. An older record here (of
   * a time this address was used before) may hold a draft that has since been sent.
   */
  async function followMove(key: DraftKey): Promise<void> {
    const before = options.previousServer?.address();
    if (!before) return;
    const serverUrl = canonicalServer(before);
    if (serverUrl === key.serverUrl) return;
    // Once only: a later try would replace what has been typed here since
    options.previousServer?.taken();
    try {
      const old = await options.files.read({ ...key, serverUrl });
      if (old !== undefined) await options.files.write(key, old);
    } catch {
      // The old record stays where it is, and nothing is carried over
    }
  }

  /**
   * The draft of an address typed into an earlier version is copied to the current address, once: the current one
   * then has a record of its own.
   */
  async function carriedOver(key: DraftKey): Promise<SharedValue> {
    const addresses = [
      () => options.files.read({ kind: 'server' }),
      async () => legacy.get(SERVER_LEGACY_KEY),
    ];
    for (const address of addresses) {
      let old: SharedValue;
      try {
        const value = await address();
        const serverUrl = value ? canonicalServer(value) : '';
        if (!serverUrl || serverUrl === key.serverUrl) continue;
        old = await options.files.read({ ...key, serverUrl });
      } catch {
        // An address that cannot be read or used carries nothing over
        continue;
      }
      // The newest record decides, a clear included: an older draft that was since sent must not come back
      if (old !== undefined) return options.files.importIfMissing(key, old);
    }
    return undefined;
  }

  async function readSharedWithStatus(key: DraftKey): Promise<SharedReadResult> {
    try {
      await followMove(key);
      const current = await options.files.read(key);
      if (current !== undefined) return { value: current, status: 'shared' };
      const carried = await carriedOver(key);
      if (carried !== undefined) return { value: carried, status: 'shared' };

      const oldValue = legacyValue(key);
      const imported = await options.files.importIfMissing(key, oldValue ?? undefined);
      // A concurrent save/clear may win between the first read and import. Never
      // overwrite it with old localStorage data; use the file's authoritative value.
      const verified = await options.files.read(key);
      if (verified !== undefined) {
        if (oldValue !== null && verified === oldValue && imported === oldValue) clearLegacy(key);
        return { value: verified, status: 'shared' };
      }
      // No legacy value and an atomic no-op import: there is no draft.
      if (oldValue === null && imported === undefined) return { value: null, status: 'shared' };
      // A disappearing/unverifiable file store is a failure; retain the old value.
      return { value: oldValue, status: 'legacy-fallback' };
    } catch {
      return { value: legacyValue(key), status: 'legacy-fallback' };
    }
  }

  async function writeShared(key: DraftKey, value: string | null): Promise<SaveResult> {
    if (!options.enabled) {
      legacy.set(draftLegacyKey(key.userId, key.place), value);
      return { status: 'legacy-fallback' };
    }

    try {
      await options.files.write(key, value);
    } catch {
      legacy.set(draftLegacyKey(key.userId, key.place), value);
      return { status: 'legacy-fallback' };
    }

    // A mismatch may be a newer save from another process. Never copy our stale
    // value back to either store; report the authoritative value to the caller.
    const verified = await options.files.read(key);
    if (verified === undefined) throw new AppError('Shared storage write could not be verified');
    if (verified !== value) return { status: 'superseded', value: verified };
    clearLegacy(key);
    return { status: 'shared' };
  }

  const draft = (serverUrl: string, userId: string, place: string): DraftKey => (
    { kind: 'draft', serverUrl: canonicalServer(serverUrl), userId, place }
  );

  return {
    getDraft: (serverUrl, userId, place) => {
      const key = draft(serverUrl, userId, place);
      return serial(key, async () => options.enabled
        ? (await readSharedWithStatus(key)).value
        : legacy.get(draftLegacyKey(userId, place)));
    },
    getDraftWithStatus: (serverUrl, userId, place) => {
      const key = draft(serverUrl, userId, place);
      return serial(key, () => options.enabled
        ? readSharedWithStatus(key)
        : Promise.resolve({ value: legacy.get(draftLegacyKey(userId, place)), status: 'legacy-fallback' as const }));
    },
    setDraft: (serverUrl, userId, place, value) => {
      const key = draft(serverUrl, userId, place);
      const normalized = value === null || value.trim() === '' ? null : value;
      return serial(key, () => writeShared(key, normalized));
    },
  };
}
