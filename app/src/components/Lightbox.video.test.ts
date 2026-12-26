// @vitest-environment jsdom
// 拡大表示の動画: 開いたら読み込んで再生する・移る／閉じると手放す・ウィンドウを閉じたら拡大表示も閉じる・開いた元のボタンからフォーカスを外す。
// jsdom は再生できないので、load・play・pause を差し替えて確認する（実際の再生は、ここでは未検証）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { LightboxItem } from '@3pino/viewer-kit-web/viewers/types';

const listeners = new Map<string, () => void>();
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, run: () => void) => {
    listeners.set(name, run);
    return () => listeners.delete(name);
  }),
}));
vi.mock('../lib/platform', async (original) => ({ ...(await original<typeof import('../lib/platform')>()), isTauri: () => true }));

const { default: Lightbox } = await import('./Lightbox.svelte');
const { ui } = await import('../lib/stores/ui.svelte');
const { videoLightboxItem } = await import('../lib/viewers');
const { WINDOW_CLOSED_EVENT } = await import('../lib/windowClosed');

const VIDEO = videoLightboxItem('clip.mp4', 'http://server/api/files/v');
const IMAGE: LightboxItem = { src: 'http://server/api/files/i', alt: 'photo.png', downloadUrl: 'http://server/api/files/i' };

let calls: string[] = [];
let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement;

beforeEach(() => {
  calls = [];
  const src = (el: HTMLMediaElement) => el.getAttribute('src') ?? '-';
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    calls.push(`load ${src(this)}`);
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    calls.push(`pause ${src(this)}`);
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    calls.push(`play ${src(this)}`);
  });
  target = document.createElement('div');
  document.body.appendChild(target);
  instance = mount(Lightbox, { target });
});
afterEach(async () => {
  if (instance) await unmount(instance);
  instance = undefined;
  target.remove();
  ui.lightbox = null;
  ui.lightboxGallery = null;
  listeners.clear();
  vi.restoreAllMocks();
});

const video = () => target.querySelector<HTMLVideoElement>('.lightbox-slide-current video');
const listening = () => vi.waitFor(() => expect(listeners.has(WINDOW_CLOSED_EVENT)).toBe(true));

/** 映像の大きさが分かった（jsdom の videoWidth はいつも 0 なので、値を決めてイベントを送る） */
function metadata(el: HTMLVideoElement): void {
  Object.defineProperty(el, 'videoWidth', { configurable: true, value: 640 });
  el.dispatchEvent(new Event('loadedmetadata'));
  flushSync();
}

describe('拡大表示の動画', () => {
  it('サーバーの URL をそのまま読み込み、メタデータの後に、ミュートで再生を始める', () => {
    ui.openLightbox(VIDEO);
    flushSync();
    const el = video()!;
    expect(el.getAttribute('src')).toBe(VIDEO.src);
    expect(el.muted).toBe(true);
    expect(calls.filter((c) => c.startsWith('play'))).toEqual([]);
    metadata(el);
    expect(calls).toContain(`play ${VIDEO.src}`);
    const download = target.querySelector<HTMLAnchorElement>('.lightbox-download')!;
    expect(download.getAttribute('href')).toBe(VIDEO.src);
    expect(download.getAttribute('download')).toBe('clip.mp4');
  });

  it('前後の画像には、画像と同じように移れる。移ったら、動画の読み込みを手放す', () => {
    vi.useFakeTimers();
    ui.openLightbox(VIDEO, () => [VIDEO, IMAGE]);
    flushSync();
    const el = video()!;
    calls = [];
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    vi.advanceTimersByTime(300);
    flushSync();
    vi.useRealTimers();
    expect(ui.lightbox?.src).toBe(IMAGE.src);
    expect(calls).toContain(`pause ${VIDEO.src}`);
    expect(el.getAttribute('src')).toBeNull();
  });

  it('ウィンドウを閉じたら、拡大表示を閉じて、読み込みと音を止める', async () => {
    ui.openLightbox(VIDEO);
    flushSync();
    const el = video()!;
    await listening();
    calls = [];
    listeners.get(WINDOW_CLOSED_EVENT)!();
    flushSync();
    expect(ui.lightbox).toBeNull();
    expect(calls).toEqual([`pause ${VIDEO.src}`, 'load -']);
    expect(el.getAttribute('src')).toBeNull();
  });

  it('ウィンドウを閉じても、画像の拡大表示はそのまま', async () => {
    ui.openLightbox(IMAGE);
    flushSync();
    await listening();
    listeners.get(WINDOW_CLOSED_EVENT)!();
    flushSync();
    expect(ui.lightbox?.src).toBe(IMAGE.src);
  });

  it('開いた元のボタンからフォーカスを外す（Space が、そのボタンを押さないように）', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    expect(document.activeElement).toBe(opener);
    ui.openLightbox(VIDEO);
    flushSync();
    expect(document.activeElement).not.toBe(opener);
    opener.remove();
  });
});
