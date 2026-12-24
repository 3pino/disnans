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

  it('prepares and caches server files under /api/files/ and /api/shared/', async () => {
    const file = { path: '/cache/dnd-out/k/photo.png', name: 'photo.png', mime: 'image/png' };
    mocks.invoke.mockResolvedValueOnce(file);

    const url = 'http://server.test/api/files/01HX';
    expect(readyAndroidDrag(url)).toBeNull();
    const got = await prepareAndroidDrag(url, 'photo.png');
    expect(got).toEqual(file);
    expect(readyAndroidDrag(url)).toEqual(file);
    expect(mocks.invoke).toHaveBeenCalledWith('api_prepare_drag', {
      args: { server: 'http://server.test', devUser: 'u1', path: '/api/files/01HX', name: 'photo.png' },
    });

    // Cached result does not re-invoke Rust.
    expect(await prepareAndroidDrag(url, 'photo.png')).toEqual(file);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it('rejects unrelated origins and non-downloadable paths', async () => {
    expect(await prepareAndroidDrag('https://evil.test/api/files/01', 'a.png')).toBeNull();
    expect(await prepareAndroidDrag('http://server.test/api/me', 'me.json')).toBeNull();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('starts drag via notifier plugin start_drag command', async () => {
    mocks.invoke.mockResolvedValueOnce(undefined);
    const ok = await startAndroidDrag({ path: '/cache/dnd-out/k/a.png', name: 'a.png', mime: 'image/png' });
    expect(ok).toBe(true);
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
    emit({ type: 'enter', x: 10, y: 20 });
    emit({ type: 'leave' });
    emit({ type: 'bad' });
    expect(mocks.addPluginListener).toHaveBeenCalledWith('notifier', 'dnd_hover', expect.any(Function));
    expect(events).toEqual([
      { type: 'enter', position: { x: 10, y: 20 } },
      { type: 'leave', position: null },
    ]);
    off();
    expect(unregister).toHaveBeenCalledTimes(1);
  });
});
