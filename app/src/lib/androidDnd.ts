import { devUser, getServerUrl } from './config';
import { downloadPath } from './download';
import { readDragShadowStyle, type DragCardMetricsInput } from './dragShadowStyle';
import { isAndroid, isTauri } from './platform';

export type PreparedDrag = { path: string; name: string; mime: string };
export type PrepareDragResult = { ok: true; file: PreparedDrag } | { ok: false; error: string };
export type StartDragResult = { ok: true } | { ok: false; error: string };
export type AndroidHoverEvent = { type: 'enter' | 'over' | 'leave'; position: { x: number; y: number } | null; own?: boolean; dragId?: string };
export type AndroidOwnDropEvent = { dragId: string; position: { x: number; y: number } | null; moved?: boolean; rotated?: boolean };
export type AndroidDragEndEvent = { dragId: string; accepted: boolean };
export type AndroidDropShareFile = { path: string; name: string; mime: string; size: number };
export type AndroidDropShare = {
  files?: AndroidDropShareFile[];
  text?: string;
  errors?: string[];
  source?: 'drop' | 'share';
  x?: number;
  y?: number;
  dropId?: number;
};

export type DeferredDragItem = { url: string; name: string; mime: string | null; size: number };
export type DeferredDragOpts = {
  dragId?: string;
  begin?: () => boolean;
  cardMetrics?: DragCardMetricsInput;
  onDownloadStart?: (name: string, cancel: () => void) => void;
  onDownloadEnd?: (name: string) => void;
  onDownloadError?: (name: string, error: string) => void;
};

export const SHARED_FRESH_TTL_MS = 60_000;
export const MAX_ANDROID_DRAG_BYTES = 100 * 1024 * 1024;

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
  opts?: { force?: boolean; cancelId?: string; isCancelled?: () => boolean },
): Promise<PrepareDragResult> {
  if (!isTauri() || !isAndroid()) return { ok: false, error: 'この環境ではドラッグできません' };
  const info = keyFor(url);
  if (!info) return { ok: false, error: 'このファイルはドラッグできません' };
  const immutable = isImmutableDragPath(info.path);
  if (!opts?.cancelId) {
    const running = inflight.get(info.key);
    if (running) return running;
  }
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

  let promise!: Promise<PrepareDragResult>;
  promise = (async (): Promise<PrepareDragResult> => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      if (opts?.isCancelled?.()) return { ok: false, error: '取り消しました' };
      const file = await invoke<PreparedDrag>('api_prepare_drag', {
        args: {
          server: info.server,
          devUser,
          path: info.path,
          name,
          ...(opts?.cancelId ? { cancelId: opts.cancelId } : {}),
        },
      });
      prepared.set(info.key, { file, freshOnce: true, fetchedAtMs: Date.now() });
      return { ok: true, file };
    } catch (err) {
      prepared.delete(info.key);
      return { ok: false, error: errorMessageOf(err) };
    } finally {
      if (inflight.get(info.key) === promise) inflight.delete(info.key);
    }
  })();
  if (!opts?.cancelId) inflight.set(info.key, promise);
  return promise;
}

/** Cancel an in-flight Android drag download in Rust. */
export async function cancelAndroidDrag(cancelId: string): Promise<void> {
  if (!isTauri() || !isAndroid() || !cancelId) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('api_cancel_drag', { cancelId });
  } catch {
    // Best-effort cancellation; caller already marks state cancelled.
  }
}

/**
 * Trigger View.startDragAndDrop with DRAG_FLAG_GLOBAL | DRAG_FLAG_GLOBAL_URI_READ.
 * Clears cached entry on failure (e.g. OS evicted cache) or when the source URL is mutable.
 */
export async function startAndroidDrag(file: PreparedDrag, url?: string, dragId?: string, cardMetrics?: DragCardMetricsInput): Promise<StartDragResult> {
  if (!isTauri() || !isAndroid()) return { ok: false, error: 'この環境ではドラッグできません' };
  const info = url ? keyFor(url) : null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const shadowStyle = readDragShadowStyle(cardMetrics);
    await invoke('plugin:notifier|start_drag', {
      path: file.path,
      name: file.name,
      mime: file.mime,
      ...(dragId ? { dragId } : {}),
      ...(shadowStyle ? { shadowStyle } : {}),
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
  cardMetrics?: DragCardMetricsInput,
): Promise<StartDragResult> {
  if (!isTauri() || !isAndroid()) return { ok: false, error: 'この環境ではドラッグできません' };
  if (items.length === 0) return { ok: false, error: 'ドラッグするファイルがありません' };
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const shadowStyle = readDragShadowStyle(cardMetrics);
    await invoke('plugin:notifier|start_drag', {
      items: items.map(({ file }) => ({ path: file.path, name: file.name, mime: file.mime })),
      ...(dragId ? { dragId } : {}),
      ...(shadowStyle ? { shadowStyle } : {}),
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
 * Listen for Android own-drag drop events triggered by plugins or chat attachments.
 * Note: chat attachment drags pass an empty `dragId`.
 */
export async function listenAndroidOwnDrop(handler: (ev: AndroidOwnDropEvent) => void): Promise<() => void> {
  if (!isTauri() || !isAndroid()) return () => {};
  const { addPluginListener } = await import('@tauri-apps/api/core');
  const listener = await addPluginListener<{ dragId?: string; x?: number; y?: number; moved?: boolean; rotated?: boolean }>('notifier', 'dnd_own_drop', (p) => {
    if (typeof p?.dragId !== 'string') return;
    const position =
      typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y)
        ? { x: p.x, y: p.y }
        : null;
    const ev: AndroidOwnDropEvent = { dragId: p.dragId, position };
    if (typeof p.moved === 'boolean') ev.moved = p.moved;
    if (typeof p.rotated === 'boolean') ev.rotated = p.rotated;
    handler(ev);
  });
  return () => {
    void listener.unregister().catch(() => {});
  };
}

/**
 * Listen for Android native drag-ended events (fires for external drops, cancels, and after self drops).
 */
export async function listenAndroidDragEnd(handler: (ev: AndroidDragEndEvent) => void): Promise<() => void> {
  if (!isTauri() || !isAndroid()) return () => {};
  const { addPluginListener } = await import('@tauri-apps/api/core');
  const listener = await addPluginListener<{ dragId?: string; accepted?: boolean }>('notifier', 'dnd_drag_ended', (p) => {
    handler({
      dragId: typeof p?.dragId === 'string' ? p.dragId : '',
      accepted: p?.accepted === true,
    });
  });
  return () => {
    void listener.unregister().catch(() => {});
  };
}

const DEFERRED_TTL_MS = 15 * 60 * 1000;
type DeferredEntry = {
  url: string;
  name: string;
  size: number;
  expiresAtMs: number;
  onDownloadStart?: DeferredDragOpts['onDownloadStart'];
  onDownloadEnd?: DeferredDragOpts['onDownloadEnd'];
  onDownloadError?: DeferredDragOpts['onDownloadError'];
};
const deferredItems = new Map<string, DeferredEntry>();
const activeDeferredCancels = new Map<string, (reason?: string) => void>();
let deferredSeq = 0;
let cancelSeq = 0;
let deferredListenerPromise: Promise<void> | null = null;
let dragEndListenerPromise: Promise<void> | null = null;
let draggingEl: HTMLElement | null = null;

function clearDraggingElement(): void {
  if (draggingEl) {
    if (draggingEl.dataset.dragState === 'dragging') delete draggingEl.dataset.dragState;
    draggingEl = null;
  }
}

/** Dim the source attachment element while an Android drag is active, clearing on drag end. */
export function markDraggingElement(el: HTMLElement | null): void {
  clearDraggingElement();
  if (!el) return;
  el.dataset.dragState = 'dragging';
  draggingEl = el;
  if (!dragEndListenerPromise && isTauri() && isAndroid()) {
    dragEndListenerPromise = (async () => {
      const { addPluginListener } = await import('@tauri-apps/api/core');
      await addPluginListener('notifier', 'dnd_drag_ended', () => clearDraggingElement());
    })().catch(() => {
      dragEndListenerPromise = null;
    });
  }
}

function pruneDeferredItems(now = Date.now()): void {
  for (const [k, v] of deferredItems) {
    if (now >= v.expiresAtMs) deferredItems.delete(k);
  }
}

async function provideDeferredFile(token: string, path: string | null, error: string | null): Promise<boolean> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const res = await invoke<{ ok?: boolean } | null>('plugin:notifier|provide_dnd_file', {
      token,
      ...(path ? { path } : {}),
      ...(error ? { error } : {}),
    });
    return res?.ok === true;
  } catch {
    return false;
  }
}

function ensureDeferredOpenListener(): Promise<void> {
  if (deferredListenerPromise) return deferredListenerPromise;
  deferredListenerPromise = (async () => {
    const { addPluginListener } = await import('@tauri-apps/api/core');
    await Promise.all([
      addPluginListener<{ token?: string; key?: string }>('notifier', 'dnd_open_request', (p) => {
        const token = typeof p?.token === 'string' ? p.token : '';
        const key = typeof p?.key === 'string' ? p.key : '';
        if (!token) return;
        pruneDeferredItems();
        const item = key ? deferredItems.get(key) : undefined;
        if (!item) {
          void provideDeferredFile(token, null, '期限切れです');
          return;
        }
        if (item.size > MAX_ANDROID_DRAG_BYTES) {
          const msg = '大きすぎるためドラッグできません';
          item.onDownloadError?.(item.name, msg);
          void provideDeferredFile(token, null, msg);
          return;
        }
        const cancelId = `dc-${++cancelSeq}`;
        let cancelled = false;
        const cancel = (reason = '取り消しました') => {
          if (cancelled) return;
          cancelled = true;
          activeDeferredCancels.delete(token);
          void cancelAndroidDrag(cancelId);
          item.onDownloadEnd?.(item.name);
          if (reason === '時間切れです') {
            item.onDownloadError?.(item.name, reason);
          } else {
            void provideDeferredFile(token, null, reason);
          }
        };
        activeDeferredCancels.set(token, cancel);
        item.onDownloadStart?.(item.name, () => cancel('取り消しました'));
        const info = keyFor(item.url);
        const force = info !== null && !isImmutableDragPath(info.path);
        void prepareAndroidDrag(item.url, item.name, { force, cancelId, isCancelled: () => cancelled }).then(async (res) => {
          activeDeferredCancels.delete(token);
          item.onDownloadEnd?.(item.name);
          if (cancelled) return;
          if (res.ok) {
            const ok = await provideDeferredFile(token, res.file.path, null);
            if (!ok) {
              // N1: OS may have evicted the cached copy, or token expired/timed out.
              clearPreparedAndroidDrag(item.url);
              item.onDownloadError?.(item.name, '期限切れまたは取り消しました');
            }
          } else {
            item.onDownloadError?.(item.name, res.error);
            await provideDeferredFile(token, null, res.error);
          }
        });
      }),
      addPluginListener<{ token?: string; reason?: string }>('notifier', 'dnd_open_cancel', (p) => {
        const token = typeof p?.token === 'string' ? p.token : '';
        if (!token) return;
        const cancel = activeDeferredCancels.get(token);
        if (!cancel) return;
        cancel(p?.reason === 'timeout' ? '時間切れです' : '取り消しました');
      }),
    ]);
  })().catch(() => {
    deferredListenerPromise = null;
  });
  return deferredListenerPromise;
}

/**
 * Return whether an item can start a deferred Android drag right away.
 * Used before long-press shows a drag card so undraggable items (e.g. >100 MiB attachments)
 * never flash a card that immediately fails.
 */
export function canStartAndroidDeferredDrag(url: string, size: number, hasDragId = false): boolean {
  if (!keyFor(url)) return false;
  if (!hasDragId && size > MAX_ANDROID_DRAG_BYTES) return false;
  return true;
}

/**
 * Start a deferred Android cross-app drag immediately with opaque DndContentProvider URIs.
 * Actual downloads run only when another app calls openFile() on a binder thread.
 * Dropping inside the same app triggers zero downloads.
 */
export async function startAndroidDeferredDrag(
  items: readonly DeferredDragItem[],
  opts: DeferredDragOpts = {},
): Promise<StartDragResult> {
  if (!isTauri() || !isAndroid()) return { ok: false, error: 'この環境ではドラッグできません' };
  if (items.length === 0) return { ok: false, error: 'ドラッグするファイルがありません' };
  if (opts.begin && !opts.begin()) return { ok: true };
  for (const item of items) {
    if (!keyFor(item.url)) return { ok: false, error: 'このファイルはドラッグできません' };
    // M5: Only reject oversized items before starting when there is no in-app destination (chat attachments).
    // Fixplor plugin drags (dragId present) can move >100 MiB files in-app with zero download;
    // external drops are still rejected inside dnd_open_request before downloading.
    if (!opts.dragId && item.size > MAX_ANDROID_DRAG_BYTES) {
      return { ok: false, error: '大きすぎるためドラッグできません' };
    }
  }
  pruneDeferredItems();
  const now = Date.now();
  const keys: string[] = [];
  const payloadItems = items.map((item) => {
    const key = `d-${now.toString(36)}-${++deferredSeq}`;
    keys.push(key);
    deferredItems.set(key, {
      url: item.url,
      name: item.name,
      size: item.size >= 0 ? item.size : -1,
      expiresAtMs: now + DEFERRED_TTL_MS,
      onDownloadStart: opts.onDownloadStart,
      onDownloadEnd: opts.onDownloadEnd,
      onDownloadError: opts.onDownloadError,
    });
    return { key, name: item.name, mime: item.mime, size: item.size >= 0 ? item.size : -1 };
  });
  try {
    await ensureDeferredOpenListener();
    if (opts.begin && !opts.begin()) {
      for (const k of keys) deferredItems.delete(k);
      return { ok: true };
    }
    const { invoke } = await import('@tauri-apps/api/core');
    const shadowStyle = readDragShadowStyle(opts.cardMetrics);
    await invoke('plugin:notifier|start_deferred_drag', {
      items: payloadItems,
      ...(opts.dragId ? { dragId: opts.dragId } : {}),
      ...(shadowStyle ? { shadowStyle } : {}),
    });
    return { ok: true };
  } catch (err) {
    for (const k of keys) deferredItems.delete(k);
    return { ok: false, error: errorMessageOf(err) };
  }
}

// ---- Android plugin osDrop router (Fixplor plugin receives drops without exposing raw paths) ----

type PluginDropHandler = (ev: Disnans.OsDropEvent) => void;
type PendingPluginDrop = {
  files: AndroidDropShareFile[];
  errors: string[];
  read: Set<string>;
  ready: Promise<void>;
  resolveReady: () => void;
  done: boolean;
};

const pluginDropHandlers = new Set<PluginDropHandler>();
const pendingPluginDrops = new Map<number, PendingPluginDrop>();
const releasedPluginDrops = new Set<number>();
let nextPluginDropId = 1_000_000;
let dropStartListener: (() => void) | null = null;
let dropStartPromise: Promise<void> | null = null;

function createPendingDrop(id: number): PendingPluginDrop {
  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  const session: PendingPluginDrop = { files: [], errors: [], read: new Set(), ready, resolveReady, done: false };
  pendingPluginDrops.set(id, session);
  return session;
}

function hitsExplorer(x: number, y: number): boolean {
  if (typeof document === 'undefined' || typeof document.elementFromPoint !== 'function') return false;
  return !!document.elementFromPoint(x, y)?.closest('.file-explorer');
}

function ensureDropStartListener(): Promise<void> {
  if (dropStartPromise) return dropStartPromise;
  dropStartPromise = (async () => {
    const { addPluginListener } = await import('@tauri-apps/api/core');
    const listener = await addPluginListener<{ id?: number; x?: number; y?: number }>('notifier', 'dnd_drop_start', (p) => {
      if (pluginDropHandlers.size === 0) return;
      if (typeof p?.id !== 'number' || typeof p?.x !== 'number' || typeof p?.y !== 'number') return;
      if (!hitsExplorer(p.x, p.y)) return;
      createPendingDrop(p.id);
      const position = { x: p.x, y: p.y };
      for (const h of [...pluginDropHandlers]) h({ id: p.id, error: null, position });
    });
    dropStartListener = () => {
      void listener?.unregister?.().catch(() => {});
    };
  })().catch(() => {
    dropStartPromise = null;
  });
  return dropStartPromise;
}

/**
 * D2: Make duplicate dropped filenames unique within a batch (case-insensitive, <= 255 UTF-8 bytes)
 * so two files named `image.jpg` from different folders never silently overwrite each other.
 */
export function uniqueDropName(name: string, usedLower: Set<string>): string {
  const firstKey = name.toLowerCase();
  if (!usedLower.has(firstKey)) {
    usedLower.add(firstKey);
    return name;
  }
  const encoder = new TextEncoder();
  const truncateUtf8 = (src: string, maxBytes: number): string => {
    let out = '';
    let used = 0;
    for (const ch of src) {
      const len = encoder.encode(ch).length;
      if (used + len > maxBytes) break;
      out += ch;
      used += len;
    }
    return out;
  };
  const dot = name.lastIndexOf('.');
  const hasExt = dot > 0 && dot < name.length - 1;
  const stem = hasExt ? name.slice(0, dot) : name;
  const ext = hasExt ? name.slice(dot) : '';
  let n = 2;
  while (true) {
    const suffix = ` (${n})${ext}`;
    const limit = Math.max(1, 255 - encoder.encode(suffix).length);
    const candidate = `${truncateUtf8(stem, limit)}${suffix}`;
    const key = candidate.toLowerCase();
    if (!usedLower.has(key)) {
      usedLower.add(key);
      return candidate;
    }
    n++;
  }
}

async function discardSharedFiles(files: readonly AndroidDropShareFile[]): Promise<void> {
  if (files.length === 0) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await Promise.all(files.map((f) => invoke('discard_shared_file', { path: f.path }).catch(() => {})));
}

/**
 * Route an incoming Android native drop to an active plugin `.file-explorer` view.
 * When `share.dropId` was locked at drop time (`dnd_drop_start`), routes to that locked
 * session even if the user navigated away or closed the panel during staging (D1).
 */
export function routeAndroidDrop(share: AndroidDropShare): boolean {
  if (share.source !== 'drop') return false;
  const files = share.files ?? [];
  const errors = share.errors ?? [];
  if (typeof share.dropId === 'number') {
    if (releasedPluginDrops.delete(share.dropId)) {
      void discardSharedFiles(files);
      return true;
    }
    const locked = pendingPluginDrops.get(share.dropId);
    if (locked) {
      locked.files = files;
      locked.errors = errors;
      locked.done = true;
      locked.resolveReady();
      return true;
    }
    return false;
  }
  if (pluginDropHandlers.size === 0) return false;
  if (typeof share.x !== 'number' || typeof share.y !== 'number') return false;
  if (!hitsExplorer(share.x, share.y)) return false;
  const position = { x: share.x, y: share.y };
  if (files.length === 0) {
    const error = errors.length > 0 ? errors.join(' / ') : null;
    for (const h of [...pluginDropHandlers]) h({ id: null, error, position });
    return true;
  }
  const id = nextPluginDropId++;
  const session = createPendingDrop(id);
  session.files = files;
  session.errors = errors;
  session.done = true;
  session.resolveReady();
  for (const h of [...pluginDropHandlers]) h({ id, error: null, position });
  return true;
}

/**
 * Android `ui.osDrop` adapter for plugins (such as Fixplor).
 * Files stay inside `disnans-share/` and are read/discarded strictly via dedicated commands.
 */
export function createAndroidPluginOsDrop(): Disnans.OsDropPort & {
  listenDragEnd?: (handler: (ev: AndroidDragEndEvent) => void) => Promise<() => void>;
} {
  return {
    listenNative: (handler) => listenAndroidHover((ev) => handler({ type: ev.type, paths: [], position: ev.position, own: ev.own, dragId: ev.dragId })),
    listenOwnDrop: (handler) => listenAndroidOwnDrop((ev) => { if (ev.dragId) handler(ev); }),
    listenDragEnd: (handler) => listenAndroidDragEnd(handler),
    async listen(handler) {
      pluginDropHandlers.add(handler);
      await ensureDropStartListener();
      return () => {
        pluginDropHandlers.delete(handler);
      };
    },
    async entries(id) {
      const session = pendingPluginDrops.get(id);
      if (!session) return { entries: [], skipped: [] };
      await session.ready;
      if (!pendingPluginDrops.has(id)) return { entries: [], skipped: [] };
      const usedLower = new Set<string>();
      const entries: Disnans.OsDropEntry[] = session.files.map((f) => ({
        rel: uniqueDropName(f.name, usedLower),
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
      if (!session.done) {
        releasedPluginDrops.add(id);
        session.resolveReady();
        return;
      }
      const unread = session.files.filter((f) => !session.read.has(f.path));
      await discardSharedFiles(unread);
    },
    rootsOf: () => [],
    entriesFromRoots: async () => [],
  };
}

/** Test helper to clear prepared drag cache. */
export function resetAndroidDragCache(): void {
  prepared.clear();
  inflight.clear();
  deferredItems.clear();
  activeDeferredCancels.clear();
  deferredListenerPromise = null;
  dragEndListenerPromise = null;
  clearDraggingElement();
  pluginDropHandlers.clear();
  pendingPluginDrops.clear();
  releasedPluginDrops.clear();
  dropStartListener?.();
  dropStartListener = null;
  dropStartPromise = null;
}
