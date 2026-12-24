import { devUser, getServerUrl } from './config';
import { downloadPath } from './download';
import { isAndroid, isTauri } from './platform';

export type PreparedDrag = { path: string; name: string; mime: string };
export type AndroidHoverEvent = { type: 'enter' | 'over' | 'leave'; position: { x: number; y: number } | null };

const prepared = new Map<string, PreparedDrag>();
const inflight = new Map<string, Promise<PreparedDrag | null>>();

function keyFor(url: string): { server: string; path: string; key: string } | null {
  const server = getServerUrl();
  const path = downloadPath(url, server);
  if (!path) return null;
  return { server, path, key: `${server}\0${path}` };
}

/**
 * Return the cached drag file immediately if already prepared, or null if not yet downloaded.
 */
export function readyAndroidDrag(url: string): PreparedDrag | null {
  const info = keyFor(url);
  return info ? (prepared.get(info.key) ?? null) : null;
}

/**
 * Download an attachment or shared folder file into cacheDir/dnd-out/ so a subsequent
 * Android drag can start synchronously with a FileProvider content:// URI.
 */
export async function prepareAndroidDrag(url: string, name: string): Promise<PreparedDrag | null> {
  if (!isTauri() || !isAndroid()) return null;
  const info = keyFor(url);
  if (!info) return null;
  const existing = prepared.get(info.key);
  if (existing) return existing;
  const running = inflight.get(info.key);
  if (running) return running;
  const promise = (async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const result = await invoke<PreparedDrag>('api_prepare_drag', {
        args: { server: info.server, devUser, path: info.path, name },
      });
      prepared.set(info.key, result);
      return result;
    } catch {
      return null;
    } finally {
      inflight.delete(info.key);
    }
  })();
  inflight.set(info.key, promise);
  return promise;
}

/**
 * Trigger View.startDragAndDrop with DRAG_FLAG_GLOBAL | DRAG_FLAG_GLOBAL_URI_READ.
 */
export async function startAndroidDrag(file: PreparedDrag): Promise<boolean> {
  if (!isTauri() || !isAndroid()) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('plugin:notifier|start_drag', {
      path: file.path,
      name: file.name,
      mime: file.mime,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Listen for Android native drag hover events so ChatView can highlight its drop overlay.
 */
export async function listenAndroidHover(handler: (ev: AndroidHoverEvent) => void): Promise<() => void> {
  if (!isTauri() || !isAndroid()) return () => {};
  const { addPluginListener } = await import('@tauri-apps/api/core');
  const listener = await addPluginListener<{ type?: string; x?: number; y?: number }>('notifier', 'dnd_hover', (p) => {
    const type = p?.type === 'enter' || p?.type === 'over' || p?.type === 'leave' ? p.type : null;
    if (!type) return;
    const position =
      typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y)
        ? { x: p.x, y: p.y }
        : null;
    handler({ type, position });
  });
  return () => {
    void listener.unregister().catch(() => {});
  };
}

/** Test helper to clear prepared drag cache. */
export function resetAndroidDragCache(): void {
  prepared.clear();
  inflight.clear();
}
