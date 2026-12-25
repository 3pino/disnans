// @vitest-environment jsdom
// プラグインの「共有フォルダから選択」画面: 一覧・フォルダ・単一／複数／フォルダだけ・取り消し
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { SharedEntry } from '../lib/protocol/SharedEntry';

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (ev: any) => void>();
  return {
    listeners,
    list: vi.fn(),
    canStartAndroidDeferredDrag: vi.fn((_url: string, size: number) => size <= 100 * 1024 * 1024),
    readyAndroidDrag: vi.fn(() => null),
    startAndroidDrag: vi.fn(async () => ({ ok: true as const })),
    startAndroidDeferredDrag: vi.fn(async (): Promise<{ ok: true } | { ok: false; error: string }> => ({ ok: true })),
    markDraggingElement: vi.fn((el: HTMLElement | null) => {
      if (el) el.dataset.dragState = 'dragging';
      else document.querySelectorAll('[data-drag-state="dragging"]').forEach((n) => n.removeAttribute('data-drag-state'));
    }),
    listenAndroidHover: vi.fn(async (cb: (ev: any) => void) => {
      listeners.set('hover', cb);
      return () => listeners.delete('hover');
    }),
    listenAndroidOwnDrop: vi.fn(async (cb: (ev: any) => void) => {
      listeners.set('ownDrop', cb);
      return () => listeners.delete('ownDrop');
    }),
    listenAndroidDragEnd: vi.fn(async (cb: (ev: any) => void) => {
      listeners.set('dragEnd', cb);
      return () => listeners.delete('dragEnd');
    }),
    isAndroid: vi.fn(() => false),
    isTauri: vi.fn(() => false),
  };
});
vi.mock('../lib/transport/shared', () => ({
  sharedApi: { list: mocks.list },
  sharedUrl: (path: string) => `http://server.test/api/shared/${path}`,
}));
vi.mock('../lib/platform', async (orig) => ({
  ...(await orig<typeof import('../lib/platform')>()),
  isAndroid: mocks.isAndroid,
  isTauri: mocks.isTauri,
}));
vi.mock('../lib/androidDnd', () => ({
  canStartAndroidDeferredDrag: mocks.canStartAndroidDeferredDrag,
  readyAndroidDrag: mocks.readyAndroidDrag,
  startAndroidDrag: mocks.startAndroidDrag,
  startAndroidDeferredDrag: mocks.startAndroidDeferredDrag,
  markDraggingElement: mocks.markDraggingElement,
  listenAndroidHover: mocks.listenAndroidHover,
  listenAndroidOwnDrop: mocks.listenAndroidOwnDrop,
  listenAndroidDragEnd: mocks.listenAndroidDragEnd,
}));

import SharedPicker from './SharedPicker.svelte';
import { pickSharedFiles } from '../lib/plugins/sharedPicker';

const e = (path: string, kind: 'file' | 'dir' = 'file'): SharedEntry => ({
  name: path.split('/').pop()!,
  path,
  kind,
  size: 1,
  modified: 1,
  mime: null,
  message_id: null,
  file_id: null,
});

const tree: Record<string, SharedEntry[]> = {
  '': [e('docs', 'dir'), e('a.txt')],
  docs: [e('docs/b.txt')],
};

let app: ReturnType<typeof mount> | undefined;
beforeEach(() => {
  mocks.listeners.clear();
  mocks.list.mockReset();
  mocks.list.mockImplementation(async (p: string) => tree[p] ?? []);
  mocks.canStartAndroidDeferredDrag.mockClear();
  mocks.canStartAndroidDeferredDrag.mockImplementation((_url: string, size: number) => size <= 100 * 1024 * 1024);
  mocks.readyAndroidDrag.mockReturnValue(null);
  mocks.startAndroidDrag.mockClear();
  mocks.startAndroidDeferredDrag.mockReset();
  mocks.startAndroidDeferredDrag.mockResolvedValue({ ok: true });
  mocks.markDraggingElement.mockClear();
  mocks.isAndroid.mockReturnValue(false);
  mocks.isTauri.mockReturnValue(false);
});
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
});

const flush = async () => {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve();
    flushSync();
  }
};
const rows = () => [...document.querySelectorAll<HTMLButtonElement>('.shared-picker-row')].map((b) => b.textContent?.trim());
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text)!;

describe('SharedPicker（共有フォルダから選択）', () => {
  it('一覧を出す（フォルダが先）', async () => {
    const ondone = vi.fn();
    app = mount(SharedPicker, { target: document.body, props: { ondone } });
    await flush();
    expect(rows()).toEqual(['docs/', 'a.txt']);
  });

  it('単一: ファイルを押すと、その 1 件で ondone', async () => {
    const ondone = vi.fn();
    app = mount(SharedPicker, { target: document.body, props: { ondone } });
    await flush();
    button('a.txt').click();
    flushSync();
    expect(ondone).toHaveBeenCalledWith([expect.objectContaining({ path: 'a.txt' })]);
  });

  it('フォルダを開いて、中のファイルを選べる。上へで戻る', async () => {
    app = mount(SharedPicker, { target: document.body, props: { ondone: vi.fn() } });
    await flush();
    button('docs/').click();
    await flush();
    expect(mocks.list).toHaveBeenLastCalledWith('docs');
    expect(rows()).toEqual(['b.txt']);
    button('上へ').click();
    await flush();
    expect(rows()).toEqual(['docs/', 'a.txt']);
  });

  it('取り消すと null', async () => {
    const ondone = vi.fn();
    app = mount(SharedPicker, { target: document.body, props: { ondone } });
    await flush();
    button('取り消す').click();
    expect(ondone).toHaveBeenCalledWith(null);
  });

  it('複数: 押すと選び、確定で全部の件。0 件のときは確定できない', async () => {
    const ondone = vi.fn();
    app = mount(SharedPicker, { target: document.body, props: { multiple: true, ondone } });
    await flush();
    expect(button('選択（0）').disabled).toBe(true);
    button('a.txt').click();
    flushSync();
    button('docs/').click();
    await flush();
    button('b.txt').click();
    flushSync();
    button('上へ').click();
    await flush();
    button('選択（2）').click();
    expect(ondone.mock.calls[0][0].map((x: SharedEntry) => x.path)).toEqual(['a.txt', 'docs/b.txt']);
  });

  it('フォルダだけ: ファイルは並ばず、フォルダに「選択」を押して確定できる', async () => {
    const ondone = vi.fn();
    app = mount(SharedPicker, { target: document.body, props: { folderOnly: true, ondone } });
    await flush();
    expect(rows()).toEqual(['docs/']);
    expect(button('選択（0）').disabled).toBe(true);
    button('選択').click();
    flushSync();
    expect(ondone).not.toHaveBeenCalled();
    button('選択（1）').click();
    expect(ondone).toHaveBeenCalledWith([expect.objectContaining({ path: 'docs', kind: 'dir' })]);
  });

  it('読めなければエラーを出す（固定の文ではなく、理由の文）', async () => {
    mocks.list.mockRejectedValueOnce(new Error('サーバーに届きません'));
    app = mount(SharedPicker, { target: document.body, props: { ondone: vi.fn() } });
    await flush();
    expect(document.querySelector('[role=alert]')?.textContent).toContain('サーバーに届きません');
  });
  it('starts immediate deferred drag card with cardMetrics on long-press and handles lift/2-finger/stale cleanup', async () => {
    mocks.isAndroid.mockReturnValue(true);
    mocks.isTauri.mockReturnValue(true);
    vi.useFakeTimers();
    try {
      const ondone = vi.fn();
      app = mount(SharedPicker, { target: document.body, props: { ondone } });
      await flush();
      const row = button('a.txt');
      const makeTouchEv = (type: string, touches: { x: number; y: number; id: number }[], changed = touches) => {
        const ev = new Event(type, { bubbles: true, cancelable: true });
        const t = (p: { x: number; y: number; id: number }) => ({ identifier: p.id, clientX: p.x, clientY: p.y });
        Object.defineProperty(ev, 'touches', { value: touches.map(t) });
        Object.defineProperty(ev, 'changedTouches', { value: changed.map(t) });
        return ev;
      };

      // touchstart alone never starts drag.
      row.dispatchEvent(makeTouchEv('touchstart', [{ x: 20, y: 20, id: 1 }]));
      expect(mocks.startAndroidDeferredDrag).not.toHaveBeenCalled();

      // Scrolling away before 450ms cancels without starting drag.
      row.dispatchEvent(makeTouchEv('touchmove', [{ x: 20, y: 60, id: 1 }]));
      vi.advanceTimersByTime(500);
      expect(mocks.startAndroidDeferredDrag).not.toHaveBeenCalled();

      // Pressing finger 1 lifts while finger 2 stays down -> cancels timer.
      row.dispatchEvent(makeTouchEv('touchstart', [{ x: 20, y: 20, id: 1 }]));
      vi.advanceTimersByTime(100);
      row.dispatchEvent(makeTouchEv('touchend', [{ x: 100, y: 20, id: 2 }], [{ x: 20, y: 20, id: 1 }]));
      vi.advanceTimersByTime(500);
      expect(mocks.startAndroidDeferredDrag).not.toHaveBeenCalled();

      // Holding for 450ms shows card and starts deferred drag with cardMetrics.
      row.dispatchEvent(makeTouchEv('touchstart', [{ x: 20, y: 20, id: 1 }]));
      await Promise.resolve();
      vi.advanceTimersByTime(460);
      flushSync();
      expect(mocks.startAndroidDeferredDrag).toHaveBeenCalledTimes(1);
      expect((mocks.startAndroidDeferredDrag.mock.calls[0] as unknown[])[1]).toEqual(
        expect.objectContaining({ cardMetrics: expect.objectContaining({ textSize: expect.any(Number) }) }),
      );
      expect(row.classList.contains('is-dragging')).toBe(true);
      expect(document.querySelector<HTMLElement>('body > div.ghost')?.hidden).toBe(false);

      // Lifting without moving drops back and suppresses trailing click.
      mocks.listeners.get('ownDrop')?.({ dragId: '', position: { x: 22, y: 21 }, moved: false });
      await vi.waitFor(() => expect(row.classList.contains('is-dragging')).toBe(false));
      row.click();
      expect(ondone).not.toHaveBeenCalled();

      // Even if a stale cached file exists in readyAndroidDrag, always start deferred drag instead of reusing it.
      mocks.readyAndroidDrag.mockReturnValue({ path: '/cache/dnd-out/stale/a.txt', name: 'a.txt', mime: 'text/plain' } as any);
      mocks.startAndroidDrag.mockClear();
      mocks.startAndroidDeferredDrag.mockClear();
      row.dispatchEvent(makeTouchEv('touchstart', [{ x: 20, y: 20, id: 5 }]));
      await Promise.resolve();
      vi.advanceTimersByTime(460);
      flushSync();
      expect(mocks.startAndroidDrag).not.toHaveBeenCalled();
      expect(mocks.startAndroidDeferredDrag).toHaveBeenCalledTimes(1);
      mocks.listeners.get('ownDrop')?.({ dragId: '', position: { x: 20, y: 20 }, moved: false });
      await vi.waitFor(() => expect(row.classList.contains('is-dragging')).toBe(false));
      mocks.readyAndroidDrag.mockReturnValue(null);

      // No end notification -> fresh 1-finger touchstart clears stale drag state.
      row.dispatchEvent(makeTouchEv('touchstart', [{ x: 20, y: 20, id: 3 }]));
      await Promise.resolve();
      vi.advanceTimersByTime(460);
      flushSync();
      expect(row.classList.contains('is-dragging')).toBe(true);
      row.dispatchEvent(makeTouchEv('touchstart', [{ x: 20, y: 20, id: 4 }]));
      flushSync();
      expect(row.classList.contains('is-dragging')).toBe(false);
      expect(document.querySelector<HTMLElement>('body > div.ghost')?.hidden).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('pickSharedFiles（口）', () => {
  it('画面を開いて、選んだ結果を返す。終わったら画面は外す', async () => {
    const p = pickSharedFiles({});
    await flush();
    button('a.txt').click();
    await expect(p).resolves.toEqual([expect.objectContaining({ path: 'a.txt' })]);
    expect(document.querySelector('[role=dialog]')).toBeNull();
  });
});
