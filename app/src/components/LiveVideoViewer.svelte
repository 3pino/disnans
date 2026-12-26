<script lang="ts" module>
  import type { VideoSurface } from '../lib/call/screen/videoSurface';

  /** ScreenShareViewer puts the surface of the video being viewed here */
  export const LIVE_VIDEO = Symbol('live-video');
  export type LiveVideoContext = () => VideoSurface | null;
</script>

<script lang="ts">
  import { getContext, untrack } from 'svelte';
  import { DOUBLE_TAP_ZOOM, IDENTITY_VIEW, MIN_ZOOM, clampView, pinchView, zoomAt, type Point, type ZoomView } from '@3pino/app-kit-web/core/zoom';
  import { zoomGesture, type GestureFrame } from '@3pino/app-kit-web/core/zoomGesture';
  import { panByWheel, wheelDelta } from '@3pino/viewer-kit-web/viewers/wheelPan';
  import type { ViewerProps } from '@3pino/viewer-kit-web/viewers/types';
  import { liveCanvas } from '../lib/call/screen/videoSurface';

  // A live video in the full-screen view (the LightboxView kind 'live'). Zoom, pan and taps work like the image viewer
  // of viewer-kit-web; only the picture is a canvas that follows the decoded frames.
  let { alt, active, onzoom, ontap, tapMode = 'close', onimagetap }: ViewerProps = $props();

  const surface = getContext<LiveVideoContext>(LIVE_VIDEO);

  /** A tap on the background closes after this long (to tell it from a double tap) */
  const CLOSE_DELAY = 300;

  let view = $state<ZoomView>({ ...IDENTITY_VIEW });
  let stageEl = $state<HTMLDivElement>();
  let canvasEl = $state<HTMLCanvasElement>();
  const transform = $derived(`translate(${view.x}px, ${view.y}px) scale(${view.scale})`);
  const zoomed = $derived(view.scale > MIN_ZOOM);
  let startView: ZoomView = IDENTITY_VIEW;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const z = zoomed;
    untrack(() => onzoom?.(z));
  });

  $effect(() => {
    if (!active) {
      view = { ...IDENTITY_VIEW };
      clearTimeout(closeTimer);
    }
  });

  function onPicture(p: Point): boolean {
    if (!canvasEl || !stageEl) return false;
    const s = stageEl.getBoundingClientRect();
    const r = canvasEl.getBoundingClientRect();
    return p.x >= r.left - s.left && p.x <= r.right - s.left && p.y >= r.top - s.top && p.y <= r.bottom - s.top;
  }

  function centered(p: Point): Point {
    return { x: p.x - (stageEl?.clientWidth ?? 0) / 2, y: p.y - (stageEl?.clientHeight ?? 0) / 2 };
  }

  function fit(v: ZoomView): ZoomView {
    const stage = { w: stageEl?.clientWidth ?? 0, h: stageEl?.clientHeight ?? 0 };
    const picture = { w: canvasEl?.offsetWidth ?? 0, h: canvasEl?.offsetHeight ?? 0 };
    return clampView(v, stage, picture);
  }

  function wheelScroll(node: HTMLElement) {
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || !active || view.scale <= MIN_ZOOM) return;
      e.preventDefault();
      const { dx, dy } = wheelDelta(e);
      view = fit(panByWheel(view, dx, dy));
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return { destroy: () => node.removeEventListener('wheel', onWheel) };
  }

  const gesture = {
    panOne: () => active && view.scale > MIN_ZOOM,
    start: () => {
      startView = view;
      clearTimeout(closeTimer);
    },
    move: (first: GestureFrame, now: GestureFrame) => {
      if (!active) return;
      view = fit(pinchView(startView, centered(first.mid), first.dist, centered(now.mid), now.dist));
    },
    tap: (p: Point, double: boolean) => {
      if (!active) return;
      if (double) {
        clearTimeout(closeTimer);
        view = fit(view.scale > MIN_ZOOM ? { ...IDENTITY_VIEW } : zoomAt(view, DOUBLE_TAP_ZOOM, centered(p)));
        return;
      }
      if (tapMode === 'media' && onPicture(p)) {
        closeTimer = setTimeout(() => onimagetap?.(), CLOSE_DELAY);
        return;
      }
      if (view.scale > MIN_ZOOM || !ontap) return;
      closeTimer = setTimeout(() => ontap?.(), CLOSE_DELAY);
    },
    wheel: (factor: number, p: Point) => {
      if (active) view = fit(zoomAt(view, view.scale * factor, centered(p)));
    },
  };

  const shown = $derived(surface?.() ?? null);
</script>

<svelte:window onresize={() => (view = fit(view))} />

<div class="live-viewer" class:zoomed role="presentation" bind:this={stageEl} use:zoomGesture={gesture} use:wheelScroll>
  {#if shown}
    <canvas bind:this={canvasEl} class="live-viewer-picture" style:transform use:liveCanvas={shown} aria-label={alt}></canvas>
  {/if}
</div>

<style>
  .live-viewer {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    overflow: hidden;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    cursor: zoom-out;
  }
  .live-viewer.zoomed {
    cursor: grab;
  }
  .live-viewer-picture {
    position: relative;
    max-width: calc(100vw - 32px);
    max-height: calc(100dvh - 96px);
    object-fit: contain;
    border-radius: var(--radius-xs);
    box-shadow: var(--shadow-media);
    pointer-events: none;
  }
</style>
