// @vitest-environment jsdom
// チャットの動画の枠: サムネイル、枠の形、0.2 秒でのアイコン、押すと再生
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { Thumb, VideoSize } from '../lib/videoThumbStore';

const thumb: Thumb = { picture: new Blob(['p'], { type: 'image/webp' }), width: 1080, height: 1920 };
const held = vi.fn<(key: string) => Thumb | null | undefined>();
const get = vi.fn<() => Promise<Thumb | null>>();
const sizeOf = vi.fn<(key: string) => VideoSize | undefined>();
vi.mock('../lib/videoThumb', () => ({ videoThumbs: { held: (k: string) => held(k), size: (k: string) => sizeOf(k), get: () => get() } }));

const { default: VideoCard } = await import('./VideoCard.svelte');

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement;
let created = 0;
let revoked: string[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  held.mockReset();
  get.mockReset();
  sizeOf.mockReset();
  created = 0;
  revoked = [];
  URL.createObjectURL = () => `blob:${++created}`;
  URL.revokeObjectURL = (u: string) => void revoked.push(u);
  // Every card is on screen
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private changed: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.changed([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  );
  target = document.createElement('div');
  document.body.appendChild(target);
});
afterEach(async () => {
  if (instance) await unmount(instance);
  instance = undefined;
  target.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const onplay = vi.fn();
function render(imageClass?: string): HTMLAnchorElement {
  const props = { class: 'frame', imageClass, href: '/api/files/1', name: 'clip.mp4', size: 3_000_000, src: '/api/files/1', thumbKey: 'file:1:3000000', onplay };
  instance = mount(VideoCard, { target, props });
  flushSync();
  return target.querySelector('a')!;
}
const state = () => (target.querySelector('.video-card-picture') ? 'picture' : target.querySelector('.video-card-file') ? 'icon' : 'blank');
const after = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  flushSync();
};
/** The size of the empty canvas that gives the box its shape */
const shape = () => ['width', 'height'].map((a) => target.querySelector('.video-card-shape')!.getAttribute(a)).join('x');

describe('VideoCard', () => {
  it('a picture at hand is shown at once, without the icon first', () => {
    held.mockReturnValue(thumb);
    sizeOf.mockReturnValue({ width: 1080, height: 1920 });
    const card = render();
    expect(state()).toBe('picture');
    expect(target.querySelector('.video-card-picture')!.getAttribute('src')).toBe('blob:1');
    expect(card.querySelector('.video-card-mark .lucide-film')).not.toBeNull();
    expect(card.classList.contains('frame')).toBe(true);
    expect(get).not.toHaveBeenCalled();
  });

  it('stays empty for 0.2 s, then shows the icon with the name and size until the picture comes', async () => {
    let made: (t: Thumb) => void = () => {};
    get.mockReturnValue(new Promise((r) => (made = r)));
    render();
    await after(199);
    expect(state()).toBe('blank');
    await after(1);
    expect(state()).toBe('icon');
    expect(target.textContent).toContain('clip.mp4');
    expect(target.textContent).toContain('2.9 MB');
    made(thumb);
    await after(0);
    expect(state()).toBe('picture');
  });

  it('has the shape of 1280x720 until the video is known, then that of the video', async () => {
    get.mockResolvedValue(thumb);
    const card = render('frame-img');
    expect(shape()).toBe('1280x720');
    expect(card.style.getPropertyValue('--att-h')).toBe('720px');
    expect(target.querySelector('.video-card-shape')!.classList.contains('frame-img')).toBe(true);
    await after(0);
    expect(shape()).toBe('1080x1920');
    expect(card.style.getPropertyValue('--att-h')).toBe('1920px');
    expect(Number(card.style.getPropertyValue('--att-r'))).toBeCloseTo(1080 / 1920);
  });

  it('has the shape of a video made before from the first render', () => {
    sizeOf.mockReturnValue({ width: 400, height: 400 });
    get.mockReturnValue(new Promise(() => {}));
    const card = render();
    expect(card.style.getPropertyValue('--att-r')).toBe('1');
    expect(card.style.aspectRatio).toBe('1 / 1');
    // Where the frame's own CSS gives the size, there is no canvas inside to give it
    expect(target.querySelector('.video-card-shape')).toBeNull();
  });

  it('keeps the icon when no picture can be made', async () => {
    get.mockResolvedValue(null);
    render();
    await after(0);
    expect(state()).toBe('icon');
  });

  it('plays when pressed, and releases the object URL when it goes', async () => {
    held.mockReturnValue(thumb);
    const card = render();
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    card.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(onplay).toHaveBeenCalledTimes(1);
    await unmount(instance!);
    instance = undefined;
    expect(revoked).toEqual(['blob:1']);
  });
});
