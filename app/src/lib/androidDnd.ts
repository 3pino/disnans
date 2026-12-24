import { devUser, getServerUrl } from './config';
import { downloadPath } from './download';
import { isAndroid, isTauri } from './platform';

export type PreparedDrag = { path: string; name: string; mime: string };
export type PrepareDragResult = { ok: true; file: PreparedDrag } | { ok: false; error: string };
export type StartDragResult = { ok: true } | { ok: false; error: string };
export type AndroidHoverEvent = { type: 'enter' | 'over' | 'leave'; position: { x: number; y: number } | null; own?: boolean; dragId?: string };
export type AndroidOwnDropEvent = { dragId: string; position: { x: number; y: number } | null };
export type AndroidDropShareFile = { path: string; name: string; mime: string; size: number };
export type AndroidDropShare = {
  files?: AndroidDropShareFile[];
  text?: string;
  errors?: string[];
  source?: 'drop' | 'share';
  x?: number;
  y?: number;
};

export const SHARED_FRESH_TTL_MS = 60_000;

type PreparedEntry = { file: PreparedDrag; freshOnce: boolean; fetchedAtMs: number };

const prepared = new Map<string, PreparedEntry>();
const inflight = new Map<string, Promise<PrepareDragResult>>();

function keyFor(url: string): { server: string; path: string; key: string } | null {
  const server = getServerUrl();
  const path = downloadPath(url, server);
  if (!path) return null;
  return { server, path, key: `${server}\0${path}` };
}

function isImmutableDragPath(path: string): boolean {
  return path.startsWith('/api/files/');
}

function errorMessageOf(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message.trim()) {
    return err.message.trim();
  }
  return err instanceof Error ? err.message : String(err || 'ドラッグを準備できませんでした');
}

/**
 * Return the cached drag file immediately if already prepared, or null if not yet downloaded.
 */
export function readyAndroidDrag(url: string): PreparedDrag | null {
  const info = keyFor(url);
  return info ? (prepared.get(info.key)?.file ?? null) : null;
}

/**
 * Drop a prepared drag entry from memory (e.g. after a mutable shared file drag or start failure).
 */
export function clearPreparedAndroidDrag(url: string): void {
  const info = keyFor(url);
  if (!info) return;
  prepared.delete(info.key);
}

/**
 * Download an attachment or shared folder file into cacheDir/dnd-out/ so a subsequent
 * Android drag can start with a FileProvider content:// URI.
 * Immutable `/api/files/` items are reused across drags.
 * Mutable `/api/shared/` items allow one immediate reuse right after preparation completes
 * (so retrying after moving too early works), then re-fetch on subsequent drags (D1).
 */
export async function prepareAndroidDrag(
  url: string,
  name: string,
  opts?: { force?: boolean },
): Promise<PrepareDragResult> {
  if (!isTauri() || !isAndroid()) return { ok: false, error: 'この環境ではドラッグできません' };
  const info = keyFor(url);
  if (!info) return { ok: false, error: 'このファイルはドラッグできません' };
  const immutable = isImmutableDragPath(info.path);
  const running = inflight.get(info.key);
  if (running) return running;
  if (!opts?.force) {
    const existing = prepared.get(info.key);
    if (existing) {
      if (immutable) return { ok: true, file: existing.file };
      if (existing.freshOnce && Date.now() - existing.fetchedAtMs < SHARED_FRESH_TTL_MS) {
        // Consume the one-time reuse; startAndroidDrag deletes it after the drag completes.
        existing.freshOnce = false;
        return { ok: true, file: existing.file };
      }
    }
  }
  if (!immutable) prepared.delete(info.key);

  const promise = (async (): Promise<PrepareDragResult> => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const file = await invoke<PreparedDrag>('api_prepare_drag', {
        args: { server: info.server, devUser, path: info.path, name },
      });
      prepared.set(info.key, { file, freshOnce: true, fetchedAtMs: Date.now() });
      return { ok: true, file };
    } catch (err) {
      prepared.delete(info.key);
      return { ok: false, error: errorMessageOf(err) };
    } finally {
      inflight.delete(info.key);
    }
  })();
  inflight.set(info.key, promise);
  return promise;
}

/**
 * Trigger View.startDragAndDrop with DRAG_FLAG_GLOBAL | DRAG_FLAG_GLOBAL_URI_READ.
 * Clears cached entry on failure (e.g. OS evicted cache) or when the source URL is mutable.
 */
export async function startAndroidDrag(file: PreparedDrag, url?: string, dragId?: string): Promise<StartDragResult> {
  if (!isTauri() || !isAndroid()) return { ok: false, error: 'この環境ではドラッグできません' };
  const info = url ? keyFor(url) : null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('plugin:notifier|start_drag', {
      path: file.path,
      name: file.name,
      mime: file.mime,
      ...(dragId ? { dragId } : {}),
    });
    if (info && !isImmutableDragPath(info.path)) prepared.delete(info.key);
    return { ok: true };
  } catch (err) {
    if (info) prepared.delete(info.key);
    return { ok: false, error: errorMessageOf(err) };
  }
}

/**
 * Trigger View.startDragAndDrop for one or more prepared files (used by the Fixplor plugin).
 */
export async function startAndroidDragMany(
  items: readonly { file: PreparedDrag; url: string }[],
  dragId?: string,
): Promise<StartDragResult> {
  if (!isTauri() || !isAndroid()) return { ok: false, error: 'この環境ではドラッグできません' };
  if (items.length === 0) return { ok: false, error: 'ドラッグするファイルがありません' };
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('plugin:notifier|start_drag', {
      items: items.map(({ file }) => ({ path: file.path, name: file.name, mime: file.mime })),
      ...(dragId ? { dragId } : {}),
    });
    for (const { url } of items) {
      const info = keyFor(url);
      if (info && !isImmutableDragPath(info.path)) prepared.delete(info.key);
    }
    return { ok: true };
  } catch (err) {
    for (const { url } of items) {
      const info = keyFor(url);
      if (info) prepared.delete(info.key);
    }
    return { ok: false, error: errorMessageOf(err) };
  }
}

/**
 * Listen for Android native drag hover events so ChatView and plugins can highlight drop targets.
 */
export async function listenAndroidHover(handler: (ev: AndroidHoverEvent) => void): Promise<() => void> {
  if (!isTauri() || !isAndroid()) return () => {};
  const { addPluginListener } = await import('@tauri-apps/api/core');
  const listener = await addPluginListener<{ type?: string; x?: number; y?: number; own?: boolean; dragId?: string }>('notifier', 'dnd_hover', (p) => {
    const type = p?.type === 'enter' || p?.type === 'over' || p?.type === 'leave' ? p.type : null;
    if (!type) return;
    const position =
      typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y)
        ? { x: p.x, y: p.y }
        : null;
    const ev: AndroidHoverEvent = { type, position };
    if (p?.own === true) ev.own = true;
    if (typeof p?.dragId === 'string' && p.dragId) ev.dragId = p.dragId;
    handler(ev);
  });
  return () => {
    void listener.unregister().catch(() => {});
  };
}

/**
 * Listen for Android own-drag drop events triggered by plugins using `ui.dragOut(..., { dragId })`.
 */
export async function listenAndroidOwnDrop(handler: (ev: AndroidOwnDropEvent) => void): Promise<() => void> {
  if (!isTauri() || !isAndroid()) return () => {};
  const { addPluginListener } = await import('@tauri-apps/api/core');
  const listener = await addPluginListener<{ dragId?: string; x?: number; y?: number }>('notifier', 'dnd_own_drop', (p) => {
    if (typeof p?.dragId !== 'string' || !p.dragId) return;
    const position =
      typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y)
        ? { x: p.x, y: p.y }
        : null;
    handler({ dragId: p.dragId, position });
  });
  return () => {
    void listener.unregister().catch(() => {});
  };
}

// ---- Android plugin osDrop router (Fixplor plugin receives drops without exposing raw paths) ----

type PluginDropHandler = (ev: Disnans.OsDropEvent) => void;
type PendingPluginDrop = { files: AndroidDropShareFile[]; errors: string[]; read: Set<string> };

const pluginDropHandlers = new Set<PluginDropHandler>();
const pendingPluginDrops = new Map<number, PendingPluginDrop>();
let nextPluginDropId = 1;

/**
 * Route an incoming Android native drop to an active plugin `.file-explorer` view when
 * the drop lands on top of it. Returns true if handled by the plugin router.
 */
export function routeAndroidDrop(share: AndroidDropShare): boolean {
  if (share.source !== 'drop' || pluginDropHandlers.size === 0) return false;
  if (typeof share.x !== 'number' || typeof share.y !== 'number') return false;
  if (typeof document === 'undefined' || typeof document.elementFromPoint !== 'function') return false;
  const top = document.elementFromPoint(share.x, share.y);
  if (!top?.closest('.file-explorer')) return false;
  const files = share.files ?? [];
  const errors = share.errors ?? [];
  const position = { x: share.x, y: share.y };
  if (files.length === 0) {
    const error = errors.length > 0 ? errors.join(' / ') : null;
    for (const h of [...pluginDropHandlers]) h({ id: null, error, position });
    return true;
  }
  const id = nextPluginDropId++;
  pendingPluginDrops.set(id, { files, errors, read: new Set() });
  for (const h of [...pluginDropHandlers]) h({ id, error: null, position });
  return true;
}

/**
 * Android `ui.osDrop` adapter for plugins (such as Fixplor).
 * Files stay inside `disnans-share/` and are read/discarded strictly via dedicated commands.
 */
export function createAndroidPluginOsDrop(): Disnans.OsDropPort {
  return {
    listenNative: (handler) => listenAndroidHover((ev) => handler({ type: ev.type, paths: [], position: ev.position, own: ev.own, dragId: ev.dragId })),
    listenOwnDrop: (handler) => listenAndroidOwnDrop(handler),
    async listen(handler) {
      pluginDropHandlers.add(handler);
      return () => {
        pluginDropHandlers.delete(handler);
      };
    },
    async entries(id) {
      const session = pendingPluginDrops.get(id);
      if (!session) return { entries: [], skipped: [] };
      const entries: Disnans.OsDropEntry[] = session.files.map((f) => ({
        rel: f.name,
        dir: false as const,
        size: f.size,
        read: async () => {
          session.read.add(f.path);
          const { invoke } = await import('@tauri-apps/api/core');
          const buf = await invoke<ArrayBuffer>('read_shared_file', { path: f.path });
          return new Blob([buf], { type: f.mime });
        },
      }));
      return { entries, skipped: session.errors };
    },
    async release(id) {
      const session = pendingPluginDrops.get(id);
      if (!session) return;
      pendingPluginDrops.delete(id);
      const unread = session.files.filter((f) => !session.read.has(f.path));
      if (unread.length === 0) return;
      const { invoke } = await import('@tauri-apps/api/core');
      await Promise.all(unread.map((f) => invoke('discard_shared_file', { path: f.path }).catch(() => {})));
    },
    rootsOf: () => [],
    entriesFromRoots: async () => [],
  };
}

/** Test helper to clear prepared drag cache. */
export function resetAndroidDragCache(): void {
  prepared.clear();
  inflight.clear();
  pluginDropHandlers.clear();
  pendingPluginDrops.clear();
}
