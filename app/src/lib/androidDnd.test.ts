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
  listenAndroidHover,
  prepareAndroidDrag,
  readyAndroidDrag,
  resetAndroidDragCache,
  SHARED_FRESH_TTL_MS,
  startAndroidDrag,
} from './androidDnd';

describe('androidDnd', () => {
  beforeEach(() => {
    resetAndroidDragCache();
    mocks.invoke.mockReset();
    mocks.addPluginListener.mockReset();
    mocks.isAndroid.mockReturnValue(true);
    mocks.isTauri.mockReturnValue(true);
    mocks.getServerUrl.mockReturnValue('http://server.test');
  });

  it('caches immutable /api/files/ items across drags', async () => {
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

    // Cached immutable result does not re-invoke Rust.
    expect(await prepareAndroidDrag(url, 'photo.png')).toEqual({ ok: true, file });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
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
      nowSpy.mockReturnValue(1_000 + SHARED_FRESH_TTL_MS + 1);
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
    emit({ type: 'over', x: 10, y: 20 });
    emit({ type: 'leave' });
    emit({ type: 'bad' });
    expect(mocks.addPluginListener).toHaveBeenCalledWith('notifier', 'dnd_hover', expect.any(Function));
    expect(events).toEqual([
      { type: 'over', position: { x: 10, y: 20 } },
      { type: 'leave', position: null },
    ]);
    off();
    expect(unregister).toHaveBeenCalledTimes(1);
  });
});
