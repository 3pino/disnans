// @vitest-environment jsdom
// 未読の区切り線へ移動したあと、上の画像が後から大きくなっても、区切り線の位置を保つ（利用者が動かしたら外す）。
// jsdom には配置が無いので、スクロール箱と区切り線の位置を、内容の座標から決めて動かす（実際の見え方は未検証）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import MessageList from './MessageList.svelte';

vi.mock('./MessageItem.svelte', async () => ({ default: (await import('../test-support/ChatChildStub.svelte')).default }));
vi.mock('../lib/stores/unread.svelte', async (orig) => ({
  ...(await orig<object>()),
  unread: { loaded: true, count: 1, cursor: undefined, markRead: vi.fn() },
  page: { visible: true, active: false },
  firstUnread: () => ({ id: 'm5' }),
  takePendingJump: () => false,
  registerUnreadView: () => () => {},
}));

let observers: Array<() => void> = [];
class FakeResizeObserver {
  constructor(cb: () => void) {
    observers.push(cb);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

/** 内容の座標。区切り線は divY（内容の上からの位置）。scrollTop は box.top */
const box = { top: 0, height: 600, content: 5000, divY: 3000 };
const fire = () => observers.forEach((cb) => cb());

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement | undefined;

function timeline() {
  const messages = Array.from({ length: 10 }, (_, i) => ({
    id: `m${i}`,
    body: `m${i}`,
    user_id: 'other',
    created_at: '2026-01-01T00:00:00Z',
    reply_to: null,
    attachments: [],
  }));
  return { messages, pending: [], loaded: true, loading: false, loadingOlder: false, hasMore: false, error: null, loadOlder: vi.fn(async () => {}) };
}

/** 配置の無い jsdom の代わりに、スクロール箱と区切り線の寸法を内容の座標から返す（マウントの前から効かせる） */
const realDesc = {
  clientHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!,
  scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')!,
  scrollTop: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!,
};
const realRect = Element.prototype.getBoundingClientRect;

function fakeLayout() {
  const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} }) as DOMRect;
  const isScroller = (e: Element) => e.classList.contains('message-list-scroller');
  const isDivider = (e: Element) => e.classList.contains('message-list-unread-divider');
  Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get(this: HTMLElement) { return isScroller(this) ? box.height : realDesc.clientHeight.get!.call(this); } });
  Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return isScroller(this) ? box.content : realDesc.scrollHeight.get!.call(this); } });
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) { return isScroller(this) ? box.top : realDesc.scrollTop.get!.call(this); },
    set(this: HTMLElement, v: number) { if (isScroller(this)) box.top = v; else realDesc.scrollTop.set!.call(this, v); },
  });
  Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (isScroller(this)) return rect(0, box.height);
    if (isDivider(this)) return rect(box.divY - box.top, 20);
    return realRect.call(this);
  };
}

function restoreLayout() {
  Object.defineProperty(Element.prototype, 'clientHeight', realDesc.clientHeight);
  Object.defineProperty(Element.prototype, 'scrollHeight', realDesc.scrollHeight);
  Object.defineProperty(Element.prototype, 'scrollTop', realDesc.scrollTop);
  Element.prototype.getBoundingClientRect = realRect;
}

function setupScroller(): { el: HTMLElement; divider: HTMLElement } {
  const el = target!.querySelector<HTMLElement>('.message-list-scroller')!;
  return { el, divider: el.querySelector<HTMLElement>('.message-list-unread-divider')! };
}

function userScroll(el: HTMLElement, top: number) {
  box.top = top;
  el.dispatchEvent(new Event('scroll'));
  flushSync();
}

/** 区切り線より上の画像が伸びる（内容が増え、区切り線が下がる）。ResizeObserver の後に scroll が出る */
function growAbove(px: number) {
  box.divY += px;
  box.content += px;
  fire();
}

beforeEach(() => {
  fakeLayout();
  observers = [];
  box.top = 0;
  box.height = 600;
  box.content = 5000;
  box.divY = 3000;
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver;
  HTMLElement.prototype.scrollTo = function (o?: ScrollToOptions | number) {
    if (typeof o === 'object') box.top = o.top ?? 0;
  } as never;
  target = document.createElement('div');
  document.body.appendChild(target);
  instance = mount(MessageList, { target, props: { timeline: timeline() as never, active: true } });
  flushSync();
});
afterEach(async () => {
  restoreLayout();
  if (instance) await unmount(instance);
  target?.remove();
  instance = undefined;
});

describe('未読の区切り線の位置を保つ', () => {
  it('区切り線へ移動したあと、上の内容が伸びても、区切り線の位置（上からの距離）は動かない', async () => {
    const { el, divider } = setupScroller();
    await tick();
    await tick();
    flushSync();
    // 区切り線が上から 48px に来る位置へ移動した（scrollTop = 3000 - 48）
    expect(box.top).toBe(2952);
    expect(divider.getBoundingClientRect().top).toBe(48);
    growAbove(200);
    expect(box.top).toBe(3152);
    expect(divider.getBoundingClientRect().top).toBe(48);
    // 自分が書いた scroll イベントは、利用者の操作として扱わない（位置は保たれたまま）
    el.dispatchEvent(new Event('scroll'));
    growAbove(100);
    expect(box.top).toBe(3252);
  });

  it('利用者がスクロールしたら外れる（その後に上が伸びても、位置は動かさない）', async () => {
    const { el } = setupScroller();
    await tick();
    await tick();
    flushSync();
    userScroll(el, 1000);
    growAbove(200);
    expect(box.top).toBe(1000);
  });

  it('一番下に着いたら外れる（伸びても、下へ張り付く既存の動き）', async () => {
    const { el } = setupScroller();
    await tick();
    await tick();
    flushSync();
    userScroll(el, 5000 - 600);
    growAbove(200);
    expect(box.top).toBe(5200);
  });
});
