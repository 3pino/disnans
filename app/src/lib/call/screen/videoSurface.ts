/**
 * The picture of one sharer's video stream. The decoder draws each frame here once, and every place that shows the video
 * copies it into its own canvas (one DOM element cannot be in two places).
 */
export class VideoSurface {
  #canvas: HTMLCanvasElement | null = null;
  #views = new Set<(picture: HTMLCanvasElement) => void>();
  #painted = false;

  /** The latest picture (null before the first frame) */
  get canvas(): HTMLCanvasElement | null {
    return this.#painted ? this.#canvas : null;
  }

  /** Draws a decoded frame and tells the views. The caller still owns (and closes) the frame */
  paint(frame: CanvasImageSource, width: number, height: number): boolean {
    const canvas = (this.#canvas ??= document.createElement('canvas'));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.drawImage(frame, 0, 0, width, height);
    this.#painted = true;
    for (const view of this.#views) view(canvas);
    return true;
  }

  /** Calls `view` with the picture now (if any) and after every frame. Returns how to stop */
  subscribe(view: (picture: HTMLCanvasElement) => void): () => void {
    this.#views.add(view);
    if (this.#painted && this.#canvas) view(this.#canvas);
    return () => this.#views.delete(view);
  }
}

function copy(to: HTMLCanvasElement, from: HTMLCanvasElement): void {
  if (to.width !== from.width || to.height !== from.height) {
    to.width = from.width;
    to.height = from.height;
  }
  to.getContext('2d')?.drawImage(from, 0, 0);
}

/** Svelte action: keeps a canvas in the page showing the surface */
export function liveCanvas(node: HTMLCanvasElement, surface: VideoSurface) {
  let shown = surface;
  let off = shown.subscribe((picture) => copy(node, picture));
  return {
    update(next: VideoSurface) {
      if (next === shown) return;
      off();
      shown = next;
      off = shown.subscribe((picture) => copy(node, picture));
    },
    destroy() {
      off();
    },
  };
}
