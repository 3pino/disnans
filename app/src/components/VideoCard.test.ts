// @vitest-environment jsdom
// チャットの動画の枠: サムネイル、0.2 秒でのアイコン、押すと再生
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const picture = new Blob(['p'], { type: 'image/webp' });
const held = vi.fn<(key: string) => Blob | null | undefined>();
const get = vi.fn<() => Promise<Blob | null>>();
vi.mock('../lib/videoThumb', () => ({ videoThumbs: { held: (k: string) => held(k), get: () => get() } }));

const { default: VideoCard } = await import('./VideoCard.svelte');

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement;
let created = 0;
let revoked: string[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  held.mockReset();
  get.mockReset();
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
function render(): HTMLAnchorElement {
  instance = mount(VideoCard, { target, props: { href: '/api/files/1', name: 'clip.mp4', size: 3_000_000, src: '/api/files/1', thumbKey: 'file:1:3000000', onplay } });
  flushSync();
  return target.querySelector('a')!;
}
const state = () => (target.querySelector('.video-card-picture') ? 'picture' : target.querySelector('.video-card-file') ? 'icon' : 'blank');
const after = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  flushSync();
};

describe('VideoCard', () => {
  it('a picture at hand is shown at once, without the icon first', () => {
    held.mockReturnValue(picture);
    const card = render();
    expect(state()).toBe('picture');
    expect(target.querySelector('img')!.getAttribute('src')).toBe('blob:1');
    expect(card.querySelector('.video-card-mark .lucide-file-play')).not.toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it('stays empty for 0.2 s, then shows the icon with the name and size until the picture comes', async () => {
    let made: (b: Blob) => void = () => {};
    get.mockReturnValue(new Promise((r) => (made = r)));
    render();
    await after(199);
    expect(state()).toBe('blank');
    await after(1);
    expect(state()).toBe('icon');
    expect(target.textContent).toContain('clip.mp4');
    expect(target.textContent).toContain('2.9 MB');
    made(picture);
    await after(0);
    expect(state()).toBe('picture');
  });

  it('keeps the icon when no picture can be made', async () => {
    get.mockResolvedValue(null);
    render();
    await after(0);
    expect(state()).toBe('icon');
  });

  it('plays when pressed, and releases the object URL when it goes', async () => {
    held.mockReturnValue(picture);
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
