// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  addPluginListener: vi.fn(),
  isAndroid: vi.fn(() => true),
  isTauri: vi.fn(() => true),
  getServerUrl: vi.fn(() => 'http://server.test'),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.invoke,
  addPluginListener: mocks.addPluginListener,
}));
vi.mock('./platform', async (orig) => ({
  ...(await orig<typeof import('./platform')>()),
  isAndroid: mocks.isAndroid,
  isTauri: mocks.isTauri,
}));
vi.mock('./config', async (orig) => ({
  ...(await orig<typeof import('./config')>()),
  devUser: 'u1',
  getServerUrl: mocks.getServerUrl,
}));

import {
  canStartAndroidDeferredDrag,
  createAndroidPluginOsDrop,
  listenAndroidHover,
  listenAndroidOwnDrop,
  MAX_ANDROID_DRAG_BYTES,
  prepareAndroidDrag,
  readyAndroidDrag,
  resetAndroidDragCache,
  routeAndroidDrop,
  DRAG_FRESH_TTL_MS,
  startAndroidDeferredDrag,
  startAndroidDrag,
  startAndroidDragMany,
  uniqueDropName,
} from './androidDnd';

describe('androidDnd', () => {
  beforeEach(() => {
    resetAndroidDragCache();
    mocks.invoke.mockReset().mockResolvedValue(undefined);
    mocks.addPluginListener.mockReset().mockResolvedValue({ unregister: vi.fn(async () => {}) });
    mocks.isAndroid.mockReturnValue(true);
    mocks.isTauri.mockReturnValue(true);
    mocks.getServerUrl.mockReturnValue('http://server.test');
  });

  it('asks Rust again for an attachment too, after the one immediate reuse', async () => {
    const file = { path: '/cache/dnd-out/k/photo.png', name: 'photo.png', mime: 'image/png' };
    mocks.invoke.mockResolvedValueOnce(file);

    const url = 'http://server.test/api/files/01HX';
    expect(readyAndroidDrag(url)).toBeNull();
    const got = await prepareAndroidDrag(url, 'photo.png');
    expect(got).toEqual({ ok: true, file });
    expect(readyAndroidDrag(url)).toEqual(file);
    expect(mocks.invoke).toHaveBeenCalledWith('api_prepare_drag', {
      args: { server: 'http://server.test', devUser: 'u1', path: '/api/files/01HX', name: 'photo.png' },
    });

    // Reused once for an immediate retry, then the content is checked again.
    expect(await prepareAndroidDrag(url, 'photo.png')).toEqual({ ok: true, file });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    mocks.invoke.mockResolvedValueOnce(file);
    expect(await prepareAndroidDrag(url, 'photo.png')).toEqual({ ok: true, file });
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
  });

  it('D1: reuses /api/shared/ once right after preparation, then re-fetches', async () => {
    const v1 = { path: '/cache/dnd-out/s/a.docx', name: 'a.docx', mime: 'application/octet-stream' };
    const v2 = { path: '/cache/dnd-out/s/a.docx', name: 'a.docx', mime: 'application/octet-stream' };
    const v3 = { path: '/cache/dnd-out/s/a.docx', name: 'a.docx', mime: 'application/octet-stream' };

    const url = 'http://server.test/api/shared/docs/a.docx';
    // Initial fetch finishes -> usable once without re-downloading on immediate retry.
    mocks.invoke.mockResolvedValueOnce(v1);
    expect(await prepareAndroidDrag(url, 'a.docx')).toEqual({ ok: true, file: v1 });
    expect(await prepareAndroidDrag(url, 'a.docx')).toEqual({ ok: true, file: v1 });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);

    // After the one-time reuse is consumed, the next prepare re-fetches.
    mocks.invoke.mockResolvedValueOnce(v2);
    expect(await prepareAndroidDrag(url, 'a.docx')).toEqual({ ok: true, file: v2 });
    expect(mocks.invoke).toHaveBeenCalledTimes(2);

    // Starting the drag deletes the entry immediately so the next drag re-fetches.
    mocks.invoke.mockResolvedValueOnce(undefined);
    expect(await startAndroidDrag(v2, url)).toEqual({ ok: true });
    expect(readyAndroidDrag(url)).toBeNull();

    // Wait past TTL -> also re-fetches even if unused.
    const nowSpy = vi.spyOn(Date, 'now');
    try {
      nowSpy.mockReturnValue(1_000);
      mocks.invoke.mockResolvedValueOnce(v3);
      expect(await prepareAndroidDrag(url, 'a.docx')).toEqual({ ok: true, file: v3 });
      nowSpy.mockReturnValue(1_000 + DRAG_FRESH_TTL_MS + 1);
      mocks.invoke.mockResolvedValueOnce(v3);
      expect(await prepareAndroidDrag(url, 'a.docx')).toEqual({ ok: true, file: v3 });
    } finally {
      nowSpy.mockRestore();
    }
    expect(mocks.invoke).toHaveBeenCalledTimes(5);
  });

  it('L4: returns error reasons and clears cache on startDrag failure', async () => {
    const file = { path: '/cache/dnd-out/k/a.png', name: 'a.png', mime: 'image/png' };
    const url = 'http://server.test/api/files/02HX';
    mocks.invoke.mockResolvedValueOnce(file);
    expect(await prepareAndroidDrag(url, 'a.png')).toEqual({ ok: true, file });
    expect(readyAndroidDrag(url)).toEqual(file);

    mocks.invoke.mockRejectedValueOnce(new Error('キャッシュがありません'));
    const failedStart = await startAndroidDrag(file, url);
    expect(failedStart).toEqual({ ok: false, error: 'キャッシュがありません' });
    expect(readyAndroidDrag(url)).toBeNull();

    mocks.invoke.mockRejectedValueOnce({ code: 'too_large', message: '大きすぎるためドラッグできません' });
    expect(await prepareAndroidDrag(url, 'a.png')).toEqual({
      ok: false,
      error: '大きすぎるためドラッグできません',
    });
  });

  it('rejects unrelated origins and non-downloadable paths', async () => {
    expect((await prepareAndroidDrag('https://evil.test/api/files/01', 'a.png')).ok).toBe(false);
    expect((await prepareAndroidDrag('http://server.test/api/me', 'me.json')).ok).toBe(false);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('starts drag via notifier plugin start_drag command', async () => {
    mocks.invoke.mockResolvedValueOnce(undefined);
    const res = await startAndroidDrag({ path: '/cache/dnd-out/k/a.png', name: 'a.png', mime: 'image/png' });
    expect(res).toEqual({ ok: true });
    expect(mocks.invoke).toHaveBeenCalledWith('plugin:notifier|start_drag', {
      path: '/cache/dnd-out/k/a.png',
      name: 'a.png',
      mime: 'image/png',
    });
  });

  it('forwards dnd_hover events and unregisters cleanly', async () => {
    const unregister = vi.fn(async () => {});
    let emit!: (p: unknown) => void;
    mocks.addPluginListener.mockImplementationOnce(async (_p, _e, cb) => {
      emit = cb;
      return { unregister };
    });

    const events: unknown[] = [];
    const off = await listenAndroidHover((ev) => events.push(ev));
    emit({ type: 'over', x: 10, y: 20, own: true, dragId: 'p-1' });
    emit({ type: 'leave' });
    emit({ type: 'bad' });
    expect(mocks.addPluginListener).toHaveBeenCalledWith('notifier', 'dnd_hover', expect.any(Function));
    expect(events).toEqual([
      { type: 'over', position: { x: 10, y: 20 }, own: true, dragId: 'p-1' },
      { type: 'leave', position: null },
    ]);
    off();
    expect(unregister).toHaveBeenCalledTimes(1);
  });

  it('forwards dnd_own_drop and starts multi-file plugin drags', async () => {
    const unregister = vi.fn(async () => {});
    let emit!: (p: unknown) => void;
    mocks.addPluginListener.mockImplementationOnce(async (_p, _e, cb) => {
      emit = cb;
      return { unregister };
    });
    const ownDrops: unknown[] = [];
    const off = await listenAndroidOwnDrop((ev) => ownDrops.push(ev));
    emit({ dragId: 'p-2', x: 30, y: 40 });
    emit({ x: 10, y: 20 });
    expect(mocks.addPluginListener).toHaveBeenCalledWith('notifier', 'dnd_own_drop', expect.any(Function));
    expect(ownDrops).toEqual([{ dragId: 'p-2', position: { x: 30, y: 40 } }]);
    off();
    expect(unregister).toHaveBeenCalledTimes(1);

    mocks.invoke.mockResolvedValueOnce(undefined);
    const res = await startAndroidDragMany(
      [
        { file: { path: '/cache/dnd-out/1/a.png', name: 'a.png', mime: 'image/png' }, url: 'http://server.test/api/shared/a.png' },
        { file: { path: '/cache/dnd-out/2/b.txt', name: 'b.txt', mime: 'text/plain' }, url: 'http://server.test/api/shared/b.txt' },
      ],
      'p-3',
    );
    expect(res).toEqual({ ok: true });
    expect(mocks.invoke).toHaveBeenCalledWith('plugin:notifier|start_drag', {
      items: [
        { path: '/cache/dnd-out/1/a.png', name: 'a.png', mime: 'image/png' },
        { path: '/cache/dnd-out/2/b.txt', name: 'b.txt', mime: 'text/plain' },
      ],
      dragId: 'p-3',
    });
  });

  it('routes Android drops to plugin .file-explorer, reads entries, and discards unread files on release', async () => {
    const explorerEl = document.createElement('div');
    explorerEl.className = 'file-explorer';
    document.body.appendChild(explorerEl);
    const orig = (document as Document & { elementFromPoint?: unknown }).elementFromPoint;
    (document as Document & { elementFromPoint: unknown }).elementFromPoint = () => explorerEl;
    try {
      const osDrop = createAndroidPluginOsDrop();
      const got: unknown[] = [];
      const off = await osDrop.listen((ev) => got.push(ev));

      const routed = routeAndroidDrop({
        source: 'drop',
        x: 15,
        y: 25,
        files: [
          { path: '/cache/disnans-share/1/a.txt', name: 'a.txt', mime: 'text/plain', size: 3 },
          { path: '/cache/disnans-share/2/b.txt', name: 'b.txt', mime: 'text/plain', size: 4 },
        ],
        errors: ['warn'],
      });
      expect(routed).toBe(true);
      expect(got).toHaveLength(1);
      const id = (got[0] as { id: number }).id;
      const { entries, skipped } = await osDrop.entries(id);
      expect(skipped).toEqual(['warn']);
      expect(entries).toHaveLength(2);

      // Read only the first file; release must discard the second unread file without reading it.
      mocks.invoke.mockResolvedValueOnce(new Uint8Array([1, 2, 3]).buffer);
      const first = entries[0];
      if (!first.dir) {
        const blob = await first.read();
        expect(blob.size).toBe(3);
      }
      expect(mocks.invoke).toHaveBeenCalledWith('read_shared_file', { path: '/cache/disnans-share/1/a.txt' });

      mocks.invoke.mockResolvedValueOnce(undefined);
      await osDrop.release(id);
      expect(mocks.invoke).toHaveBeenCalledWith('discard_shared_file', { path: '/cache/disnans-share/2/b.txt' });
      expect(mocks.invoke).not.toHaveBeenCalledWith('discard_shared_file', { path: '/cache/disnans-share/1/a.txt' });

      off();
    } finally {
      (document as Document & { elementFromPoint?: unknown }).elementFromPoint = orig;
      explorerEl.remove();
    }
  });

  it('D1/D2: locks plugin drop destination at dnd_drop_start even after panel closes, and deduplicates names', async () => {
    const explorerEl = document.createElement('div');
    explorerEl.className = 'file-explorer';
    document.body.appendChild(explorerEl);
    let emitDropStart!: (p: unknown) => void;
    mocks.addPluginListener.mockImplementationOnce(async (_p, e, cb) => {
      if (e === 'dnd_drop_start') emitDropStart = cb;
      return { unregister: vi.fn(async () => {}) };
    });
    const orig = (document as Document & { elementFromPoint?: unknown }).elementFromPoint;
    (document as Document & { elementFromPoint: unknown }).elementFromPoint = () => explorerEl;
    try {
      const osDrop = createAndroidPluginOsDrop();
      const got: Disnans.OsDropEvent[] = [];
      const off = await osDrop.listen((ev) => got.push(ev));

      emitDropStart({ id: 77, x: 20, y: 30 });
      expect(got).toEqual([{ id: 77, error: null, position: { x: 20, y: 30 } }]);

      // Panel closes before native staging completes: elementFromPoint now returns document.body.
      (document as Document & { elementFromPoint: unknown }).elementFromPoint = () => document.body;
      const entriesPromise = osDrop.entries(77);
      const routed = routeAndroidDrop({
        source: 'drop',
        dropId: 77,
        x: 20,
        y: 30,
        files: [
          { path: '/cache/disnans-share/a/image.jpg', name: 'image.jpg', mime: 'image/jpeg', size: 10 },
          { path: '/cache/disnans-share/b/image.jpg', name: 'image.jpg', mime: 'image/jpeg', size: 12 },
          { path: '/cache/disnans-share/c/IMAGE.JPG', name: 'IMAGE.JPG', mime: 'image/jpeg', size: 14 },
        ],
        errors: [],
      });
      expect(routed).toBe(true);
      const { entries } = await entriesPromise;
      expect(entries.map((e) => e.rel)).toEqual(['image.jpg', 'image (2).jpg', 'IMAGE (3).JPG']);
      expect(uniqueDropName('doc.pdf', new Set(['doc.pdf']))).toBe('doc (2).pdf');
      await osDrop.release(77);
      off();
    } finally {
      (document as Document & { elementFromPoint?: unknown }).elementFromPoint = orig;
      explorerEl.remove();
    }
  });

  it('F1: startAndroidDeferredDrag respects begin() and downloads only on dnd_open_request', async () => {
    let emitOpen!: (p: { token: string; key: string }) => void;
    let emitCancel!: (p: { token: string; reason?: string }) => void;
    mocks.addPluginListener.mockImplementation(async (_p, e, cb) => {
      if (e === 'dnd_open_request') emitOpen = cb;
      if (e === 'dnd_open_cancel') emitCancel = cb;
      return { unregister: vi.fn(async () => {}) };
    });

    // begin() === false (finger already lifted) -> never invokes start_deferred_drag.
    const skipped = await startAndroidDeferredDrag(
      [{ url: 'http://server.test/api/shared/a.pdf', name: 'a.pdf', mime: 'application/pdf', size: 100 }],
      { dragId: 'p-skip', begin: () => false },
    );
    expect(skipped).toEqual({ ok: true });
    expect(mocks.invoke).not.toHaveBeenCalled();

    // M5: Fixplor plugin drags (dragId present) allow >100 MiB items so in-app moves still work.
    // Chat attachments (no dragId) still reject >100 MiB before starting the drag.
    const chatTooLarge = await startAndroidDeferredDrag(
      [{ url: 'http://server.test/api/files/01HUGE', name: 'huge.bin', mime: null, size: MAX_ANDROID_DRAG_BYTES + 1 }],
      { begin: () => true },
    );
    expect(chatTooLarge.ok).toBe(false);
    expect(mocks.invoke).not.toHaveBeenCalled();

    mocks.invoke.mockResolvedValueOnce({ tokens: ['tok-big'] });
    const pluginBig = await startAndroidDeferredDrag(
      [{ url: 'http://server.test/api/shared/huge.bin', name: 'huge.bin', mime: null, size: MAX_ANDROID_DRAG_BYTES + 1 }],
      { dragId: 'p-big', begin: () => true },
    );
    expect(pluginBig.ok).toBe(true);
    const bigArgs = mocks.invoke.mock.calls[0][1] as { items: { key: string }[] };
    mocks.invoke.mockResolvedValueOnce({ ok: true });
    emitOpen({ token: 'tok-big-ext', key: bigArgs.items[0].key });
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('plugin:notifier|provide_dnd_file', {
        token: 'tok-big-ext',
        error: '大きすぎるためドラッグできません',
      }),
    );
    mocks.invoke.mockClear();

    const onDownloadStart = vi.fn();
    const onDownloadEnd = vi.fn();
    const onDownloadError = vi.fn();
    mocks.invoke.mockResolvedValueOnce({ tokens: ['tok-a'] });
    const started = await startAndroidDeferredDrag(
      [{ url: 'http://server.test/api/files/01PDF', name: 'a.pdf', mime: 'application/pdf', size: 100 }],
      { dragId: 'p-ok', begin: () => true, onDownloadStart, onDownloadEnd, onDownloadError },
    );
    expect(started).toEqual({ ok: true });
    const startArgs = mocks.invoke.mock.calls[0][1] as { items: { key: string }[] };
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith('plugin:notifier|start_deferred_drag', expect.objectContaining({ dragId: 'p-ok' }));

    mocks.invoke
      .mockResolvedValueOnce({ path: '/cache/dnd-out/k/a.pdf', name: 'a.pdf', mime: 'application/pdf' })
      .mockResolvedValueOnce({ ok: true });
    emitOpen({ token: 'tok-a', key: startArgs.items[0].key });
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('plugin:notifier|provide_dnd_file', {
        token: 'tok-a',
        path: '/cache/dnd-out/k/a.pdf',
      }),
    );
    expect(onDownloadStart).toHaveBeenCalledTimes(1);
    expect(onDownloadEnd).toHaveBeenCalledTimes(1);
    expect(onDownloadError).not.toHaveBeenCalled();

    // N1: ok: false clears the prepared entry and reports error.
    expect(readyAndroidDrag('http://server.test/api/files/01PDF')).not.toBeNull();
    mocks.invoke
      .mockResolvedValueOnce({ path: '/cache/dnd-out/k/a.pdf', name: 'a.pdf', mime: 'application/pdf' })
      .mockResolvedValueOnce({ ok: false });
    emitOpen({ token: 'tok-evicted', key: startArgs.items[0].key });
    await vi.waitFor(() => expect(onDownloadError).toHaveBeenCalledTimes(1));
    expect(readyAndroidDrag('http://server.test/api/files/01PDF')).toBeNull();

    // N1/N3: dnd_open_cancel triggers api_cancel_drag and dismisses progress.
    mocks.invoke.mockImplementation((cmd) => (cmd === 'api_prepare_drag' ? new Promise(() => {}) : Promise.resolve(true)));
    emitOpen({ token: 'tok-timeout', key: startArgs.items[0].key });
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('api_prepare_drag', expect.objectContaining({ args: expect.objectContaining({ cancelId: 'dc-3' }) })));
    emitCancel({ token: 'tok-timeout', reason: 'timeout' });
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('api_cancel_drag', { cancelId: 'dc-3' }));
    expect(onDownloadEnd).toHaveBeenCalledTimes(3);
    // Pre-check prevents showing a drag card for oversized or unsupported items.
    expect(canStartAndroidDeferredDrag('http://server.test/api/files/01OK', 100, false)).toBe(true);
    expect(canStartAndroidDeferredDrag('http://server.test/api/files/01HUGE', MAX_ANDROID_DRAG_BYTES + 1, false)).toBe(false);
    expect(canStartAndroidDeferredDrag('http://server.test/api/shared/01HUGE', MAX_ANDROID_DRAG_BYTES + 1, true)).toBe(true);
    expect(canStartAndroidDeferredDrag('https://other.example/file.png', 100, false)).toBe(false);

    const ownDropCb = vi.fn();
    await listenAndroidOwnDrop(ownDropCb);
    const emitOwn = mocks.addPluginListener.mock.calls.find((c) => c[1] === 'dnd_own_drop')?.[2];
    expect(emitOwn).toBeTypeOf('function');
    emitOwn({ dragId: '', x: 50, y: 80, moved: false });
    expect(ownDropCb).toHaveBeenCalledWith({ dragId: '', position: { x: 50, y: 80 }, moved: false });
    emitOwn({ dragId: '', x: 180, y: 80, moved: false, rotated: true });
    expect(ownDropCb).toHaveBeenCalledWith({ dragId: '', position: { x: 180, y: 80 }, moved: false, rotated: true });
  });

  it('re-checks begin() after awaiting ensureDeferredOpenListener before invoking native start', async () => {
    vi.resetModules();
    let resolveListener!: () => void;
    const listenerReady = new Promise<void>((res) => {
      resolveListener = res;
    });
    const freshInvoke = vi.fn().mockResolvedValue({ tokens: ['tok-late'] });
    const freshAddListener = vi.fn(async () => {
      await listenerReady;
      return { unregister: vi.fn(async () => {}) };
    });
    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: freshInvoke,
      addPluginListener: freshAddListener,
    }));
    const fresh = await import('./androidDnd');
    let stillDown = true;
    const p = fresh.startAndroidDeferredDrag(
      [{ url: 'http://server.test/api/files/01AWAIT', name: 'a.png', mime: 'image/png', size: 100 }],
      { begin: () => stillDown },
    );
    // Finger lifts while ensureDeferredOpenListener() is still awaiting.
    stillDown = false;
    resolveListener();
    const res = await p;
    expect(res).toEqual({ ok: true });
    expect(freshInvoke).not.toHaveBeenCalled();
  });

  it('asks Rust again on every dnd_open_request, even within 60s, for both kinds of files', async () => {
    vi.resetModules();
    let emitOpen!: (p: { token: string; key: string }) => void;
    const freshInvoke = vi.fn();
    const freshAddListener = vi.fn(async (_p: string, e: string, cb: (p: { token: string; key: string }) => void) => {
      if (e === 'dnd_open_request') emitOpen = cb;
      return { unregister: vi.fn(async () => {}) };
    });
    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: freshInvoke,
      addPluginListener: freshAddListener,
    }));
    const fresh = await import('./androidDnd');

    const sharedUrl = 'http://server.test/api/shared/docs/live.txt';
    const fileUrl = 'http://server.test/api/files/01STATIC';
    freshInvoke.mockResolvedValueOnce({ tokens: ['tok-s', 'tok-f'] });
    const started = await fresh.startAndroidDeferredDrag(
      [
        { url: sharedUrl, name: 'live.txt', mime: 'text/plain', size: 10 },
        { url: fileUrl, name: 'static.txt', mime: 'text/plain', size: 10 },
      ],
      { begin: () => true },
    );
    expect(started).toEqual({ ok: true });
    const startArgs = freshInvoke.mock.calls[0][1] as { items: { key: string }[] };
    const [sharedKey, fileKey] = startArgs.items.map((i) => i.key);
    freshInvoke.mockClear();

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    try {
      // First shared open fetches v1.
      freshInvoke
        .mockResolvedValueOnce({ path: '/cache/dnd-out/s/live-v1.txt', name: 'live.txt', mime: 'text/plain' })
        .mockResolvedValueOnce({ ok: true });
      emitOpen({ token: 'open-s1', key: sharedKey });
      await vi.waitFor(() =>
        expect(freshInvoke).toHaveBeenCalledWith('plugin:notifier|provide_dnd_file', {
          token: 'open-s1',
          path: '/cache/dnd-out/s/live-v1.txt',
        }),
      );

      // Second shared open within 60s must re-fetch and return v2, not stale v1.
      nowSpy.mockReturnValue(15_000);
      freshInvoke
        .mockResolvedValueOnce({ path: '/cache/dnd-out/s/live-v2.txt', name: 'live.txt', mime: 'text/plain' })
        .mockResolvedValueOnce({ ok: true });
      emitOpen({ token: 'open-s2', key: sharedKey });
      await vi.waitFor(() =>
        expect(freshInvoke).toHaveBeenCalledWith('plugin:notifier|provide_dnd_file', {
          token: 'open-s2',
          path: expect.any(String),
        }),
      );
      const sharedPrepareCalls = freshInvoke.mock.calls.filter((c) => c[0] === 'api_prepare_drag');
      expect(sharedPrepareCalls).toHaveLength(2);
      expect(freshInvoke).toHaveBeenCalledWith('plugin:notifier|provide_dnd_file', {
        token: 'open-s2',
        path: '/cache/dnd-out/s/live-v2.txt',
      });

      // An attachment (/api/files/) can be overwritten too.
      freshInvoke
        .mockResolvedValueOnce({ path: '/cache/dnd-out/f/static.txt', name: 'static.txt', mime: 'text/plain' })
        .mockResolvedValueOnce({ ok: true });
      emitOpen({ token: 'open-f1', key: fileKey });
      await vi.waitFor(() =>
        expect(freshInvoke).toHaveBeenCalledWith('plugin:notifier|provide_dnd_file', {
          token: 'open-f1',
          path: '/cache/dnd-out/f/static.txt',
        }),
      );

      freshInvoke
        .mockResolvedValueOnce({ path: '/cache/dnd-out/f/static.txt', name: 'static.txt', mime: 'text/plain' })
        .mockResolvedValueOnce({ ok: true });
      emitOpen({ token: 'open-f2', key: fileKey });
      await vi.waitFor(() =>
        expect(freshInvoke).toHaveBeenCalledWith('plugin:notifier|provide_dnd_file', {
          token: 'open-f2',
          path: '/cache/dnd-out/f/static.txt',
        }),
      );
      const totalPrepareCalls = freshInvoke.mock.calls.filter((c) => c[0] === 'api_prepare_drag');
      expect(totalPrepareCalls).toHaveLength(4);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
