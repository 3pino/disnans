// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { Message } from '../lib/protocol/Message';

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (ev: any) => void>();
  return {
    listeners,
    isAndroid: vi.fn(() => true),
    isTauri: vi.fn(() => true),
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
  };
});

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

import MessageItem from './MessageItem.svelte';
import { ui } from '../lib/stores/ui.svelte';

const baseMessage = {
  id: 'm-att',
  author_id: 'u1',
  reply_to: null,
  reply_preview: null,
  body: '',
  attachments: [
    {
      id: 'att-1',
      file_name: 'photo.png',
      mime: 'image/png',
      size: 1024,
      width: 200,
      height: 150,
    },
  ],
  reactions: [],
  created_at: 1,
  edited_at: null,
  card: null,
  bot: null,
} as unknown as Message;

function touchEv(type: string, touches: { x: number; y: number; id?: number }[], changed = touches): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const t = (p: { x: number; y: number; id?: number }) => ({ identifier: p.id ?? 1, clientX: p.x, clientY: p.y });
  Object.defineProperty(ev, 'touches', { value: touches.map(t) });
  Object.defineProperty(ev, 'changedTouches', { value: changed.map(t) });
  return ev;
}

describe('MessageItem Android long-press immediate drag card', () => {
  let instance: ReturnType<typeof mount> | undefined;
  let target: HTMLElement | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.listeners.clear();
    mocks.isAndroid.mockReturnValue(true);
    mocks.isTauri.mockReturnValue(true);
    mocks.canStartAndroidDeferredDrag.mockClear();
    mocks.canStartAndroidDeferredDrag.mockImplementation((_url: string, size: number) => size <= 100 * 1024 * 1024);
    mocks.readyAndroidDrag.mockReturnValue(null);
    mocks.startAndroidDrag.mockClear();
    mocks.startAndroidDeferredDrag.mockReset();
    mocks.startAndroidDeferredDrag.mockResolvedValue({ ok: true });
    mocks.markDraggingElement.mockClear();
    ui.isMobile = true;
    target = document.createElement('div');
    document.body.appendChild(target);
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (instance) await unmount(instance);
    instance = undefined;
    target?.remove();
    document.body.innerHTML = '';
  });

  const mountMsg = async (msg: Message = baseMessage) => {
    instance = mount(MessageItem, { target: target!, props: { message: msg } });
    flushSync();
    await Promise.resolve();
    return target!.querySelector<HTMLElement>('[data-drag-url]')!;
  };

  it('starts deferred drag and shows card immediately on long-press without moving, and opens action sheet on lift', async () => {
    const att = await mountMsg();
    att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120 }]));
    await Promise.resolve();
    expect(mocks.startAndroidDeferredDrag).not.toHaveBeenCalled();

    vi.advanceTimersByTime(460);
    flushSync();
    expect(mocks.startAndroidDeferredDrag).toHaveBeenCalledTimes(1);
    expect(att.classList.contains('is-dragging')).toBe(true);
    expect(att.dataset.dragState).toBe('dragging');
    expect(document.querySelector<HTMLElement>('body > div.ghost')?.hidden).toBe(false);
    // 指からカードの左端までは、長押しした x で決める（OS の影にも同じ値を渡す）
    const sent = (mocks.startAndroidDeferredDrag.mock.calls[0] as unknown[])[1] as { cardMetrics?: { card?: { grabX: number } } };
    expect(sent.cardMetrics?.card?.grabX).toBe(92);
    expect(document.querySelector<HTMLElement>('body > div.ghost > .ghost-card')?.style.left).toBe('-92px');

    // Lifting without moving (moved: false) drops back and opens the action sheet.
    mocks.listeners.get('ownDrop')?.({ dragId: '', position: { x: 102, y: 121 }, moved: false });
    await vi.waitFor(() => expect(att.classList.contains('is-dragging')).toBe(false));
    expect(att.dataset.dragState).toBeUndefined();
    expect(document.querySelector<HTMLElement>('body > div.ghost')?.hidden).toBe(true);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('returns the attachment itself, undimmed before the motion starts, so nothing changes at the end', async () => {
    const att = await mountMsg();
    // 見えている要素だけが動く（jsdom は大きさが 0 なので、与える）
    att.getBoundingClientRect = () => ({ left: 40, top: 100, width: 200, height: 150, right: 240, bottom: 250, x: 40, y: 100 }) as DOMRect;
    const moved: { dimmed: string | undefined; flyers: number; frames: number }[] = [];
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
      if (this === att) moved.push({ dimmed: att.dataset.dragState, flyers: document.querySelectorAll('.flyer').length, frames: frames.length });
      return { finished: new Promise<void>(() => {}), cancel: vi.fn() } as unknown as Animation;
    } as unknown as typeof Element.prototype.animate;
    try {
      att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120 }]));
      vi.advanceTimersByTime(460);
      flushSync();
      mocks.listeners.get('ownDrop')?.({ dragId: '', position: { x: 100, y: 120 }, moved: false });
      expect(moved).toEqual([{ dimmed: undefined, flyers: 0, frames: 1 }]);
    } finally {
      Element.prototype.animate = orig;
    }
  });

  it('does not open action sheet when dropped back after moving or when interrupted', async () => {
    const att = await mountMsg();
    att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120 }]));
    await Promise.resolve();
    vi.advanceTimersByTime(460);
    flushSync();
    expect(mocks.startAndroidDeferredDrag).toHaveBeenCalledTimes(1);

    mocks.listeners.get('ownDrop')?.({ dragId: '', position: { x: 180, y: 200 }, moved: true });
    await vi.waitFor(() => expect(att.classList.contains('is-dragging')).toBe(false));
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // Interrupted by OS (dnd_drag_ended accepted: false without ownDrop).
    att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120 }]));
    await Promise.resolve();
    vi.advanceTimersByTime(460);
    flushSync();
    expect(att.classList.contains('is-dragging')).toBe(true);
    mocks.listeners.get('dragEnd')?.({ dragId: '', accepted: false });
    await vi.waitFor(() => expect(att.classList.contains('is-dragging')).toBe(false));
    expect(att.dataset.dragState).toBeUndefined();
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // Interrupted by blur resets immediately.
    att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120 }]));
    await Promise.resolve();
    vi.advanceTimersByTime(460);
    flushSync();
    expect(att.classList.contains('is-dragging')).toBe(true);
    window.dispatchEvent(new Event('blur'));
    flushSync();
    expect(att.classList.contains('is-dragging')).toBe(false);
    expect(att.dataset.dragState).toBeUndefined();
    expect(document.querySelector<HTMLElement>('body > div.ghost')?.hidden).toBe(true);
  });

  it('does not show a drag card for undraggable (>100 MiB) attachments and opens sheet directly', async () => {
    const big = {
      ...baseMessage,
      attachments: [{ ...baseMessage.attachments[0], id: 'att-big', size: 101 * 1024 * 1024 }],
    } as unknown as Message;
    const att = await mountMsg(big);
    att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120 }]));
    await Promise.resolve();
    vi.advanceTimersByTime(460);
    flushSync();
    expect(mocks.startAndroidDeferredDrag).not.toHaveBeenCalled();
    expect(att.classList.contains('is-dragging')).toBe(false);
    expect(document.querySelector<HTMLElement>('body > div.ghost')?.hidden ?? true).toBe(true);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('cleans up card and dimming when startAndroidDeferredDrag fails or 2nd finger touches', async () => {
    mocks.startAndroidDeferredDrag.mockResolvedValueOnce({ ok: false, error: '開始できませんでした' });
    const att = await mountMsg();
    att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120 }]));
    await Promise.resolve();
    vi.advanceTimersByTime(460);
    await vi.waitFor(() => expect(att.classList.contains('is-dragging')).toBe(false));
    expect(att.dataset.dragState).toBeUndefined();
    expect(document.querySelector<HTMLElement>('body > div.ghost')?.hidden).toBe(true);

    // 2nd finger before OS takeover cancels drag card.
    mocks.startAndroidDeferredDrag.mockImplementationOnce(() => new Promise(() => {}));
    att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120 }]));
    await Promise.resolve();
    vi.advanceTimersByTime(460);
    flushSync();
    expect(att.classList.contains('is-dragging')).toBe(true);
    att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120 }, { x: 160, y: 120 }]));
    await vi.waitFor(() => expect(att.classList.contains('is-dragging')).toBe(false));
    expect(document.querySelector<HTMLElement>('body > div.ghost')?.hidden).toBe(true);
  });

  it('suppresses error toast when native start rejects after finger already lifted', async () => {
    const toastSpy = vi.spyOn(ui, 'toast');
    try {
      let resolveStart!: (res: { ok: false; error: string }) => void;
      mocks.startAndroidDeferredDrag.mockImplementationOnce(
        () => new Promise((res) => { resolveStart = res; }),
      );
      const att = await mountMsg();
      att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120, id: 1 }]));
      await Promise.resolve();
      vi.advanceTimersByTime(460);
      flushSync();
      expect(att.classList.contains('is-dragging')).toBe(true);

      // Lift finger before native startDragAndDrop resolves/rejects.
      att.dispatchEvent(touchEv('touchend', [], [{ x: 100, y: 120, id: 1 }]));
      flushSync();
      resolveStart({ ok: false, error: 'startDragAndDrop failed' });
      await Promise.resolve();
      await Promise.resolve();
      flushSync();
      expect(toastSpy).not.toHaveBeenCalled();
      expect(att.classList.contains('is-dragging')).toBe(false);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();

      // When native start fails while finger is STILL down, toast IS shown.
      mocks.startAndroidDeferredDrag.mockResolvedValueOnce({ ok: false, error: 'boom' });
      // Close action sheet first
      (document.querySelector('[role="dialog"]') as HTMLElement | null)?.remove();
      att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120, id: 2 }]));
      await Promise.resolve();
      vi.advanceTimersByTime(460);
      await vi.waitFor(() => expect(toastSpy).toHaveBeenCalledWith('ドラッグを開始できませんでした: boom', 'error'));
    } finally {
      toastSpy.mockRestore();
    }
  });

  it('tracks pressing finger identifier across 2-finger release orders and clears stale drags', async () => {
    const att = await mountMsg();
    const f1 = { x: 100, y: 120, id: 1 };
    const f2 = { x: 200, y: 120, id: 2 };

    // Pressing finger 1 lifts while finger 2 remains on screen -> timer MUST cancel.
    att.dispatchEvent(touchEv('touchstart', [f1], [f1]));
    vi.advanceTimersByTime(100);
    att.dispatchEvent(touchEv('touchend', [f2], [f1]));
    vi.advanceTimersByTime(500);
    flushSync();
    expect(mocks.startAndroidDeferredDrag).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // Lifting finger 2 first while finger 1 stays down -> press MUST continue and fire.
    att.dispatchEvent(touchEv('touchstart', [f1], [f1]));
    vi.advanceTimersByTime(100);
    att.dispatchEvent(touchEv('touchend', [f1], [f2]));
    vi.advanceTimersByTime(400);
    flushSync();
    expect(mocks.startAndroidDeferredDrag).toHaveBeenCalledTimes(1);
    expect(att.classList.contains('is-dragging')).toBe(true);

    // No end notification ever arrives -> fresh 1-finger touchstart clears stale drag state.
    att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120, id: 3 }], [{ x: 100, y: 120, id: 3 }]));
    flushSync();
    expect(att.classList.contains('is-dragging')).toBe(false);
    expect(att.dataset.dragState).toBeUndefined();
    expect(document.querySelector<HTMLElement>('body > div.ghost')?.hidden).toBe(true);

    // Rotation while holding (rotated: true) returns card without opening action sheet.
    vi.advanceTimersByTime(460);
    flushSync();
    expect(att.classList.contains('is-dragging')).toBe(true);
    mocks.listeners.get('ownDrop')?.({ dragId: '', position: { x: 220, y: 200 }, moved: false, rotated: true });
    await vi.waitFor(() => expect(att.classList.contains('is-dragging')).toBe(false));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('scales image attachment textSize with TextZoom and avoids double-scaling the in-app card', async () => {
    const origGetComputed = window.getComputedStyle;
    document.documentElement.style.setProperty('--fs-base', '14px');
    window.getComputedStyle = ((el: Element, pseudo?: string | null) => {
      const base = origGetComputed.call(window, el, pseudo);
      const rawFs = (el as HTMLElement).style?.fontSize;
      return new Proxy(base, {
        get(target, prop) {
          if (prop === 'fontSize') {
            if (rawFs === '100px') return '130px';
            if (rawFs === 'var(--fs-base)') return '18.2px';
          }
          const val = Reflect.get(target, prop, target);
          return typeof val === 'function' ? val.bind(target) : val;
        },
      });
    }) as typeof window.getComputedStyle;
    try {
      const att = await mountMsg();
      att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120 }]));
      await Promise.resolve();
      vi.advanceTimersByTime(460);
      flushSync();
      expect(mocks.startAndroidDeferredDrag).toHaveBeenCalledTimes(1);
      const callOpts = (mocks.startAndroidDeferredDrag.mock.calls[0] as unknown[])[1] as {
        cardMetrics?: { textSize: number; textZoom?: number };
      };
      expect(callOpts.cardMetrics?.textSize).toBeCloseTo(18.2, 3);
      const card = document.querySelector<HTMLElement>('body > div.ghost > .ghost-card')!;
      expect(parseFloat(card.style.fontSize) * 1.3).toBeCloseTo(18.2, 3);
    } finally {
      window.getComputedStyle = origGetComputed;
    }
  });

  it('always starts deferred drag even when readyAndroidDrag has a cached copy', async () => {
    mocks.readyAndroidDrag.mockReturnValue({ path: '/cache/dnd-out/stale/photo.png', name: 'photo.png', mime: 'image/png' } as any);
    const att = await mountMsg();
    att.dispatchEvent(touchEv('touchstart', [{ x: 100, y: 120 }]));
    await Promise.resolve();
    vi.advanceTimersByTime(460);
    flushSync();
    expect(mocks.startAndroidDrag).not.toHaveBeenCalled();
    expect(mocks.startAndroidDeferredDrag).toHaveBeenCalledTimes(1);
  });
});
