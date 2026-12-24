// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ChatView from './ChatView.svelte';

vi.mock('../lib/platform', async (orig) => ({
  ...(await orig<typeof import('../lib/platform')>()),
  isAndroid: () => true,
  isLinuxDesktop: () => false,
}));
const hoverMock = vi.hoisted(() => ({
  handler: null as null | ((ev: { type: 'enter' | 'over' | 'leave'; position: { x: number; y: number } | null; own?: boolean }) => void),
}));
vi.mock('../lib/androidDnd', () => ({
  listenAndroidHover: async (fn: (ev: { type: 'enter' | 'over' | 'leave'; position: { x: number; y: number } | null; own?: boolean }) => void) => {
    hoverMock.handler = fn;
    return () => { hoverMock.handler = null; };
  },
}));
vi.mock('./MessageList.svelte', async () => ({ default: (await import('../test-support/ChatChildStub.svelte')).default }));
vi.mock('./SearchResults.svelte', async () => ({ default: (await import('../test-support/ChatChildStub.svelte')).default }));
vi.mock('./Composer.svelte', async () => ({ default: (await import('../test-support/ChatComposerStub.svelte')).default }));

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement | undefined;
const appended = (): string[] => ((globalThis as { __testAppended?: string[] }).__testAppended ?? []);

beforeEach(() => {
  (globalThis as { __testAppended?: string[] }).__testAppended = [];
  target = document.createElement('div');
  document.body.appendChild(target);
  instance = mount(ChatView, { target, props: { placeholder: 'テスト' } });
  flushSync();
});

afterEach(async () => {
  if (instance) await unmount(instance);
  target?.remove();
  instance = undefined;
  target = undefined;
  delete (globalThis as { __testAppended?: string[] }).__testAppended;
  vi.restoreAllMocks();
});

const chat = (): HTMLElement => target!.querySelector<HTMLElement>('.chat-view')!;
const overlay = (): Element | null => target!.querySelector('.chat-view-drop-overlay');

function makeTextDragEvent(type: string, text: string, opts?: { prePrevent?: boolean }): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', {
    value: {
      types: ['text/plain'],
      files: [],
      getData: (t: string) => (t === 'text/plain' ? text : ''),
    },
  });
  if (opts?.prePrevent) ev.preventDefault();
  return ev;
}

describe('ChatView Android text drops (R3 & internalDragActive)', () => {
  it('R3: skips appendText when a child input already called preventDefault(), while clearing overlay', () => {
    chat().dispatchEvent(makeTextDragEvent('dragenter', 'hello'));
    flushSync();
    expect(overlay()).not.toBeNull();

    const drop = makeTextDragEvent('drop', 'hello', { prePrevent: true });
    chat().dispatchEvent(drop);
    flushSync();
    expect(overlay()).toBeNull();
    expect(appended()).toEqual([]);
  });

  it('appends external text when not already handled by a child input', () => {
    const drop = makeTextDragEvent('drop', 'from-other-app');
    chat().dispatchEvent(drop);
    flushSync();
    expect(drop.defaultPrevented).toBe(true);
    expect(appended()).toEqual(['from-other-app']);
  });

  it('resets internalDragActive on drop and touchstart even without dragend', () => {
    // 1. dragstart marks drag as internal -> drop ignored -> bubble drop resets flag.
    window.dispatchEvent(new Event('dragstart', { bubbles: true }));
    chat().dispatchEvent(makeTextDragEvent('drop', 'internal-1'));
    expect(appended()).toEqual([]);

    // Subsequent external drop without dragend must work.
    chat().dispatchEvent(makeTextDragEvent('drop', 'external-after-drop'));
    expect(appended()).toEqual(['external-after-drop']);

    // 2. dragstart followed by touchstart (no dragend, no drop) must also reset flag.
    window.dispatchEvent(new Event('dragstart', { bubbles: true }));
    window.dispatchEvent(new Event('touchstart', { bubbles: true }));
    chat().dispatchEvent(makeTextDragEvent('drop', 'external-after-touch'));
    expect(appended()).toEqual(['external-after-drop', 'external-after-touch']);
  });

  it('clears the drop overlay on dragend, blur, touchcancel, visibilitychange, and ignores own drags', () => {
    const show = () => {
      chat().dispatchEvent(makeTextDragEvent('dragenter', 'hello'));
      flushSync();
      expect(overlay()).not.toBeNull();
    };

    show();
    window.dispatchEvent(new Event('dragend', { bubbles: true }));
    flushSync();
    expect(overlay()).toBeNull();

    show();
    window.dispatchEvent(new Event('blur'));
    flushSync();
    expect(overlay()).toBeNull();

    show();
    window.dispatchEvent(new Event('touchcancel', { bubbles: true }));
    flushSync();
    expect(overlay()).toBeNull();

    show();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    flushSync();
    expect(overlay()).toBeNull();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });

    // Own drag hover events from plugins never show the chat drop overlay.
    hoverMock.handler?.({ type: 'over', position: { x: 10, y: 10 }, own: true });
    flushSync();
    expect(overlay()).toBeNull();
  });
});
