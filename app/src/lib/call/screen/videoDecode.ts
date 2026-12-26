/**
 * Receiving side of the video codec: which codecs this device can really decode, and the decoder of one sharer.
 * WebCodecs is reached through `DecodeEnv`, so tests can stand in for it.
 */
import { VIDEO_CODECS, VideoOrder, webCodec, type VideoChunk, type VideoCodec, type VideoFrameData, type VideoMatrix } from './video';
import { VideoSurface } from './videoSurface';

export type DecodedFrame = CanvasImageSource & { displayWidth: number; displayHeight: number; close(): void };
export type DecoderLike = {
  readonly decodeQueueSize: number;
  configure(config: DecoderSettings): void;
  decode(chunk: unknown): void;
  close(): void;
};
export type DecoderSettings = {
  codec: string; optimizeForLatency: boolean;
  /** The sender's color space, for a stream that does not say it */
  colorSpace?: { primaries: VideoMatrix; transfer: 'smpte170m' | 'bt709'; matrix: VideoMatrix; fullRange: boolean };
};

function decoderSettings(codec: VideoCodec, matrix: VideoMatrix | undefined): DecoderSettings {
  return {
    codec: webCodec(codec), optimizeForLatency: true,
    ...(matrix ? { colorSpace: { primaries: matrix, transfer: matrix === 'bt709' ? 'bt709' : 'smpte170m', matrix, fullRange: false } } : {}),
  };
}

export type DecodeEnv = {
  decoder(init: { output: (frame: DecodedFrame) => void; error: (e: unknown) => void }): DecoderLike;
  chunk(init: { type: 'key' | 'delta'; timestamp: number; data: Uint8Array }): unknown;
};

type WebCodecs = {
  VideoDecoder?: {
    new (init: { output: (frame: DecodedFrame) => void; error: (e: unknown) => void }): DecoderLike & { flush(): Promise<void> };
    isConfigSupported(config: { codec: string }): Promise<{ supported?: boolean }>;
  };
  EncodedVideoChunk?: new (init: { type: 'key' | 'delta'; timestamp: number; data: Uint8Array }) => unknown;
};

/** The WebCodecs of this page, or null */
export function webDecodeEnv(scope: WebCodecs = globalThis as unknown as WebCodecs): DecodeEnv | null {
  const Decoder = scope.VideoDecoder;
  const Chunk = scope.EncodedVideoChunk;
  if (!Decoder || !Chunk) return null;
  return { decoder: (init) => new Decoder(init), chunk: (init) => new Chunk(init) };
}

function bytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** One key frame of each codec: a 320×180 picture filled with #d01010 */
export const PROBE_FRAMES: Readonly<Record<VideoCodec, string>> = Object.freeze({
  vp9: 'gkmDQmAT8As2BjgkHBg6AAEQR9j9Ygzb6c1vhyHXtHYX6ABrM0eg+cGL295i4E4x+Z/MLDtONkrclmjNYTOG5+YFDFGkv4yqS/AoxEAHjJIxmsboBqeJ1CWA0ROKfWKGOlPbpqmqefZNbfxRzIQlzKyTPWWboan0fAA=',
  vp8: 'sA8AnQEqQAG0AABHCIWFiJmEiAKCAdgH8AQNJyFLwUQnFLSoTigE+AOqLy15w0muc4aTXOcNJrnOGk1znDSa5zhpNc5w0muc4aTXOcNJrnOGk1znDSa5zhpNc5w0muc4aTXOcNJrnOGk1znDSa5zhpNc5w0muc4aTXOcNJrnOGk1znDSa4YA/v0Rx///a0Pq0Pq0P5bv//8h+/kP38h+/+QmQPVHAA==',
});

const PROBE_TIMEOUT_MS = 3000;

async function probe(codec: VideoCodec, scope: WebCodecs): Promise<boolean> {
  const env = webDecodeEnv(scope);
  if (!env || !(await scope.VideoDecoder!.isConfigSupported({ codec: webCodec(codec) })).supported) return false;
  let decoder: DecoderLike | null = null;
  try {
    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), PROBE_TIMEOUT_MS);
      const done = (ok: boolean) => { clearTimeout(timer); resolve(ok); };
      decoder = env.decoder({
        output: (frame) => {
          try {
            // Some devices decode but cannot draw the frame, so look at what reaches a canvas
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 8;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            ctx?.drawImage(frame, 0, 0, 8, 8);
            const [r, g, b] = ctx?.getImageData(4, 4, 1, 1).data ?? [];
            done(r! > 150 && g! < 90 && b! < 90);
          } catch {
            done(false);
          } finally {
            frame.close();
          }
        },
        error: () => done(false),
      });
      decoder.configure({ codec: webCodec(codec), optimizeForLatency: true });
      decoder.decode(env.chunk({ type: 'key', timestamp: 0, data: bytes(PROBE_FRAMES[codec]) }));
      // Some decoders hold the frame until more input or a flush
      void (decoder as unknown as { flush?: () => Promise<void> }).flush?.().catch(() => done(false));
    });
  } finally {
    try { (decoder as DecoderLike | null)?.close(); } catch { /* already closed */ }
  }
}

/** The codecs this device can decode and draw */
export async function probeDecoders(scope: WebCodecs = globalThis as unknown as WebCodecs): Promise<VideoCodec[]> {
  const found: VideoCodec[] = [];
  for (const codec of VIDEO_CODECS) {
    try {
      if (await probe(codec, scope)) found.push(codec);
    } catch {
      // Treated as unsupported
    }
  }
  return found;
}

/** A key frame is asked for after this long without one (it may just be arriving) */
export const KEY_FIRST_MS = 200;
export const KEY_RETRY_MS = 1000;
/** Gives up after this long and this many requests without a key frame */
export const KEY_GIVE_UP_MS = 5000;
export const KEY_GIVE_UP_ASKS = 5;
/** Gives up after this many key frames in a row of which only a part arrived (something on the way drops them) */
export const LOST_KEYS_GIVE_UP = 3;
/** Nothing at all from the sharer this long (its state comes every 3 seconds): the link has stopped, not this device */
export const SHARER_QUIET_MS = 4500;
/** A decoder that gets frames and shows nothing this long is broken */
export const OUTPUT_MS = 3000;
/** Frames waiting in the decoder beyond this mean it cannot keep up */
const MAX_DECODE_QUEUE = 30;

export type IncomingDeps = {
  env: DecodeEnv;
  now: () => number;
  requestKey: () => void;
  /** A frame reached the surface */
  onPaint: () => void;
  /** This device cannot show the stream (the fixed reason is only for the log) */
  onFail: (reason: string) => void;
  /** The page is in the background: decoding may be slowed down, so nothing is given up on */
  hidden?: () => boolean;
};

/** The video of one sharer: reorders the chunks, decodes into `surface`, and asks for key frames */
export class VideoIncoming {
  readonly surface = new VideoSurface();
  #order = new VideoOrder();
  #decoder: DecoderLike | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #needSince: number | null = null;
  #askedAt = 0;
  #asks = 0;
  /** When the oldest frame went into the decoder with nothing coming out since */
  #silentSince: number | null = null;
  #closed = false;
  /** Frames were skipped while nobody was looking */
  missed = false;
  /** When something from the sharer arrived last */
  #heardAt: number;

  constructor(private readonly deps: IncomingDeps) {
    this.#heardAt = deps.now();
  }

  get lastF(): number {
    return this.#order.lastF;
  }

  push(chunk: VideoChunk): void {
    if (this.#closed) return;
    this.#noteHeard();
    for (const frame of this.#order.push(chunk, this.deps.now())) {
      this.#decode(frame);
      if (this.#closed) return;
    }
    this.tick();
  }

  noteSent(q: number): void {
    this.#order.noteSent(q, this.deps.now());
    this.tick();
  }

  /** Something else from the sharer arrived: what it sent before has arrived, or is not coming */
  heard(): void {
    if (this.#closed) return;
    this.#noteHeard();
    this.#order.passed();
    this.tick();
  }

  /** After the link has stopped, the wait for a key frame starts over */
  #noteHeard(): void {
    const now = this.deps.now();
    if (now - this.#heardAt >= SHARER_QUIET_MS) {
      this.#needSince = null;
      this.#asks = 0;
    }
    this.#heardAt = now;
  }

  /** Stops decoding while nobody looks. The last picture stays */
  suspend(): void {
    this.#drop();
    this.#clearTimer();
  }

  /** After frames were skipped, ask for a key frame right away */
  resume(): void {
    if (this.#closed || !this.missed) return;
    this.missed = false;
    this.#ask();
  }

  /** Checks the waits. Also scheduled by itself */
  tick(): void {
    if (this.#closed) return;
    const now = this.deps.now();
    let next = this.#order.check(now);
    const soon = (ms: number) => { next = next === null ? ms : Math.min(next, ms); };
    const hidden = this.deps.hidden?.() === true;
    if (!hidden && this.#order.lostKeys >= LOST_KEYS_GIVE_UP) return this.#fail('key_lost');
    if (this.#silentSince !== null) {
      if (hidden) this.#silentSince = now;
      else if (now - this.#silentSince >= OUTPUT_MS) return this.#fail('no_output');
      soon(this.#silentSince + OUTPUT_MS - now);
    }
    if (this.#order.needKey && this.#order.receivingKey(now)) {
      // It is on the way: asking again would only add another large frame to a slow link
      this.#needSince = null;
      this.#asks = 0;
      soon(KEY_RETRY_MS);
    } else if (this.#order.needKey) {
      this.#needSince ??= now;
      const quiet = now - this.#heardAt >= SHARER_QUIET_MS;
      if (!hidden && !quiet && this.#asks >= KEY_GIVE_UP_ASKS && now - this.#needSince >= KEY_GIVE_UP_MS) return this.#fail('no_key_frame');
      const due = this.#asks === 0 ? this.#needSince + KEY_FIRST_MS : this.#askedAt + KEY_RETRY_MS;
      if (now >= due) {
        this.#ask();
        soon(KEY_RETRY_MS);
      } else soon(due - now);
    } else {
      this.#needSince = null;
      this.#asks = 0;
    }
    this.#clearTimer();
    if (next !== null) this.#timer = setTimeout(() => { this.#timer = null; this.tick(); }, Math.max(10, next));
  }

  close(): void {
    this.#closed = true;
    this.#clearTimer();
    this.#drop();
  }

  #ask(): void {
    this.#askedAt = this.deps.now();
    this.#asks++;
    this.deps.requestKey();
  }

  #clearTimer(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** Releases the decoder. A new key frame is needed after this */
  #drop(): void {
    const decoder = this.#decoder;
    this.#decoder = null;
    this.#silentSince = null;
    this.#needSince = null;
    this.#asks = 0;
    this.#order.reset();
    try { decoder?.close(); } catch { /* already closed by an error */ }
  }

  #fail(reason: string): void {
    this.close();
    this.deps.onFail(reason);
  }

  #decode(frame: VideoFrameData): void {
    try {
      if (!frame.key && this.#decoder && this.#decoder.decodeQueueSize > MAX_DECODE_QUEUE) {
        this.#drop();
        return;
      }
      // Every key frame gets a new decoder: WebKitGTK 2.52 keeps drawing at the size of the first key frame of a
      // decoder, so a resized window would be stretched. Frames still waiting in the old one are out of date anyway
      if (frame.key) {
        const old = this.#decoder;
        this.#decoder = null;
        try { old?.close(); } catch { /* already closed */ }
        const made: DecoderLike = this.deps.env.decoder({
          output: (picture) => this.#output(made, picture),
          error: () => { if (this.#decoder === made) this.#fail('decode_error'); },
        });
        made.configure(decoderSettings(frame.codec, frame.matrix));
        this.#decoder = made;
      }
      if (!this.#decoder) return;
      this.#silentSince ??= this.deps.now();
      this.#decoder.decode(this.deps.env.chunk({ type: frame.key ? 'key' : 'delta', timestamp: frame.f * 1000, data: bytes(frame.data) }));
    } catch {
      this.#fail('decode_error');
    }
  }

  #output(from: DecoderLike, picture: DecodedFrame): void {
    let drawn = false;
    try {
      if (this.#decoder !== from) return;
      drawn = this.surface.paint(picture, picture.displayWidth, picture.displayHeight);
    } catch {
      this.#fail('draw_error');
      return;
    } finally {
      picture.close();
    }
    if (!drawn) return this.#fail('draw_error');
    this.#silentSince = null;
    this.deps.onPaint();
  }
}
