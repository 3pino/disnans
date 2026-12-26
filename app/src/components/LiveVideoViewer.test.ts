// @vitest-environment jsdom
// A video stream in the thumbnails and in the full-screen view (the pictures are canvases that follow the decoder).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type Component } from 'svelte';
import CallStreams from './CallStreams.svelte';
import ScreenShareViewer from './ScreenShareViewer.svelte';
import { VideoSurface } from '../lib/call/screen/videoSurface';
import { fakeScreen, sharer } from '../test-support/screenFake';
import { reactiveScreen } from '../test-support/reactiveScreen.svelte';
import { fakeCanvas } from '../test-support/videoFake';

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement | undefined;
let drawImage: ReturnType<typeof fakeCanvas>;

beforeEach(() => {
  drawImage = fakeCanvas();
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 800 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 });
});
afterEach(async () => {
  if (instance) await unmount(instance);
  target?.remove();
  instance = undefined;
  target = undefined;
  vi.restoreAllMocks();
});

function render(component: unknown, props: Record<string, unknown>): HTMLElement {
  target = document.createElement('div');
  document.body.appendChild(target);
  instance = mount(component as Component<Record<string, unknown>>, { target, props });
  flushSync();
  return target;
}
const picture = {} as CanvasImageSource;
function painted(width = 640, height = 360): VideoSurface {
  const surface = new VideoSurface();
  surface.paint(picture, width, height);
  return surface;
}
const nameOf = () => 'Aさん';

describe('a video stream on screen', () => {
  it('the thumbnail shows the picture and follows the next frames', () => {
    const surface = painted();
    const el = render(CallStreams, { screen: fakeScreen({ sharers: [sharer('pa', { dataUrl: null, video: surface })] }), nameOf, myUserId: 'me' });
    const canvas = el.querySelector<HTMLCanvasElement>('canvas.screen-stage-media')!;
    expect([canvas.width, canvas.height]).toEqual([640, 360]);
    expect(el.querySelector('img.screen-stage-media')).toBeNull();
    drawImage.mockClear();
    surface.paint(picture, 1280, 720);
    expect([canvas.width, canvas.height]).toEqual([1280, 720]);
    // Once into the surface, once into the thumbnail
    expect(drawImage).toHaveBeenCalledTimes(2);
  });

  it('the full-screen view shows it, zooms, and keeps the zoom while frames arrive', () => {
    const surface = painted();
    const el = render(ScreenShareViewer, { screen: fakeScreen({ sharers: [sharer('pa', { dataUrl: null, video: surface })], viewerOpen: true, selectedPeer: 'pa' }), nameOf });
    const stage = el.querySelector<HTMLElement>('.lightbox-slide-current .live-viewer')!;
    const canvas = stage.querySelector('canvas')!;
    expect(canvas.width).toBe(640);
    stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, ctrlKey: true, bubbles: true, cancelable: true }));
    flushSync();
    const zoomed = canvas.style.transform;
    expect(Number(/scale\(([\d.]+)\)/.exec(zoomed)![1])).toBeGreaterThan(1);
    surface.paint(picture, 640, 360);
    flushSync();
    expect(el.querySelector('.lightbox-slide-current .live-viewer canvas')).toBe(canvas);
    expect(canvas.style.transform).toBe(zoomed);
    // The live picture cannot be downloaded
    expect(el.querySelector('.lightbox-download')).toBeNull();
  });

  it('changes between video and image as the sharer does', () => {
    const screen = reactiveScreen({ sharers: [sharer('pa')], viewerOpen: true, selectedPeer: 'pa' });
    const el = render(ScreenShareViewer, { screen, nameOf });
    expect(el.querySelector('.lightbox-slide-current .image-viewer-image')).not.toBeNull();
    screen.sharers = [sharer('pa', { dataUrl: null, video: painted() })];
    flushSync();
    expect(el.querySelector('.lightbox-slide-current .live-viewer canvas')).not.toBeNull();
    expect(el.querySelector('.lightbox-slide-current .image-viewer-image')).toBeNull();
    screen.sharers = [sharer('pa')];
    flushSync();
    expect(el.querySelector('.lightbox-slide-current .image-viewer-image')).not.toBeNull();
  });
});
