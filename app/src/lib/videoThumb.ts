// Thumbnails of the videos in the chat, made on the receiving device: the first frame, drawn from no more of the file
// than it takes (lib/videoParts). So the videos posted before have them too, and the server is not involved. A few are
// made at a time, and each is kept on the device (lib/videoThumbStore).
import { isAndroid } from '@3pino/app-kit-web/core/platform';
import { OverBudget, urlReader, videoParts } from './videoParts';
import { thumbStore, type ThumbStore } from './videoThumbStore';

/** Read at most for one video (less on Android, which may be on mobile data) */
const BUDGET = 8 * 1024 * 1024;
const BUDGET_ANDROID = 3 * 1024 * 1024;
/** The longer side of the picture: the box it is shown in (320 px) at the screen's density, up to 2x */
const BOX = 320;
/** How long the decoder may take for one attempt */
const DECODE_MS = 8_000;
/** Reading for one video ends by now, so that a hanging connection does not keep its place */
const STUCK_MS = 60_000;
/** Thumbnails made at the same time */
const PARALLEL = 2;
/** Thumbnails held in memory */
const MEMORY_MAX = 200;
/** A video that no picture could be made of is tried again after this */
export const RETRY_AFTER_MS = 7 * 24 * 60 * 60_000;

export type VideoSource = {
  url: string;
  size: number;
  /** Names the content: the same key is made once */
  key: string;
};

/** Resolves true on the event; false on an error or after `ms` */
function until(video: HTMLVideoElement, event: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean): void => {
      clearTimeout(timer);
      video.removeEventListener(event, yes);
      video.removeEventListener('error', no);
      resolve(ok);
    };
    const yes = (): void => done(true);
    const no = (): void => done(false);
    const timer = setTimeout(no, ms);
    video.addEventListener(event, yes);
    video.addEventListener('error', no);
  });
}

/**
 * The first frame of `source`, its longer side at most `px`. null when it never will have one (sound only, a codec
 * that the WebView does not have), undefined when this much of the file gave none (more of it may)
 */
export async function firstFrame(source: Blob, px: number, ms: number): Promise<Blob | null | undefined> {
  const src = URL.createObjectURL(source);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    const loaded = until(video, 'loadeddata', ms);
    video.src = src;
    // Chromium says so for a codec it does not have: nothing more has to be read
    if (!(await loaded)) return video.error?.message.includes('NO_SUPPORTED_STREAMS') ? null : undefined;
    // Loaded, and there is no picture in it
    if (!video.videoWidth || !video.videoHeight) return null;
    const scale = Math.min(1, px / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    // A frame of a video is opaque. Blank or partly transparent means that the decoder could not give its picture: the
    // frame is cut off, or (seen with hardware decoding on WebKitGTK) it does not reach the canvas
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return undefined;
    const encode = (type: string) => new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.8));
    // A WebView that cannot write WebP answers with PNG, several times as large
    const webp = await encode('image/webp');
    return webp?.type === 'image/webp' ? webp : await encode('image/jpeg');
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(src);
  }
}

/** Reads and draws one video. null: no picture can be made. Rejects when the file could not be read */
export async function makeThumb(
  { url, size }: VideoSource,
  budget: number,
  draw: (video: Blob) => Promise<Blob | null | undefined>,
): Promise<Blob | null> {
  try {
    let last: Blob | undefined;
    for await (const parts of videoParts(urlReader(url, size, budget, AbortSignal.timeout(STUCK_MS)))) {
      last = new Blob(parts as BlobPart[]);
      const made = await draw(last);
      if (made !== undefined) return made;
    }
    // WebKitGTK now and then fails on a cut-off file that it can read on the next try
    return last ? ((await draw(last)) ?? null) : null;
  } catch (e) {
    if (e instanceof OverBudget) return null;
    throw e;
  }
}

type Deps = {
  store: ThumbStore;
  make(source: VideoSource): Promise<Blob | null>;
};

/** The queue and what is remembered, apart from reading and drawing */
export function createThumbs({ store, make }: Deps) {
  const memory = new Map<string, Blob | null>();
  const making = new Map<string, Promise<Blob | null>>();
  let running = 0;
  const waiting: (() => void)[] = [];

  function remember(key: string, made: Blob | null): void {
    memory.set(key, made);
    if (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value!);
  }

  function release(): void {
    running--;
    waiting.shift()?.();
  }

  /** Waits for a free place; an aborted caller leaves the line */
  function place(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const take = (): void => {
        signal.removeEventListener('abort', leave);
        running++;
        resolve();
      };
      const leave = (): void => {
        waiting.splice(waiting.indexOf(take), 1);
        reject(signal.reason);
      };
      if (signal.aborted) reject(signal.reason);
      else if (running < PARALLEL) take();
      else {
        waiting.push(take);
        signal.addEventListener('abort', leave);
      }
    });
  }

  async function makeAndKeep(source: VideoSource): Promise<Blob | null> {
    try {
      const made = await make(source);
      // A hidden app may be kept from decoding: that says nothing about the video
      if (!made && document.visibilityState === 'hidden') return null;
      remember(source.key, made);
      await store.put(source.key, made ? { picture: made } : { failedAt: Date.now() });
      return made;
    } catch {
      // Could not be read this time: tried again the next time it is shown
      return null;
    }
  }

  return {
    /** What is at hand without waiting: a picture, null (none can be made), or undefined (not known yet) */
    held: (key: string): Blob | null | undefined => memory.get(key),
    /**
     * The thumbnail of `source`, or null when there is none. Aborting `signal` rejects a call still waiting for its
     * turn; one being read is finished
     */
    async get(source: VideoSource, signal: AbortSignal): Promise<Blob | null> {
      const { key } = source;
      if (memory.has(key)) return memory.get(key)!;
      if (!making.has(key)) {
        const stored = await store.get(key);
        if (stored && 'picture' in stored) {
          remember(key, stored.picture);
          return stored.picture;
        }
        if (stored && Date.now() - stored.failedAt < RETRY_AFTER_MS) {
          remember(key, null);
          return null;
        }
      }
      signal.throwIfAborted();
      let job = making.get(key);
      if (!job) {
        await place(signal);
        // Another tile may have made it, or started to, while this one waited
        job = making.get(key);
        if (job || memory.has(key)) {
          release();
          if (!job) return memory.get(key)!;
        } else {
          job = makeAndKeep(source).finally(() => {
            making.delete(key);
            release();
          });
          making.set(key, job);
        }
      }
      return job;
    },
  };
}

const px = (): number => Math.round(BOX * Math.min(2, window.devicePixelRatio || 1));

export const videoThumbs = createThumbs({
  store: thumbStore,
  make: (source) => makeThumb(source, isAndroid() ? BUDGET_ANDROID : BUDGET, (video) => firstFrame(video, px(), DECODE_MS)),
});
