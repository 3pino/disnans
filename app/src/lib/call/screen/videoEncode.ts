/**
 * Sending side of the video codec with WebCodecs (Windows, and the camera on Windows and Linux).
 * The Linux screen is encoded by the capture itself (screen_video.rs). WebCodecs is reached through `EncodeEnv`,
 * so tests can stand in for it.
 */
import { VIDEO_CODECS, readMatrix, webCodec, type VideoCodec, type VideoMatrix } from './video';
import type { ScreenSource } from './types';

export type EncodedChunk = { readonly type: 'key' | 'delta'; readonly byteLength: number; copyTo(to: Uint8Array): void };
/** What an encoder says beside a chunk (only after it was configured) */
export type EncodedMetadata = { decoderConfig?: { colorSpace?: { matrix?: string | null } } };
type EncoderInit = { output: (chunk: EncodedChunk, metadata?: EncodedMetadata) => void; error: (e: unknown) => void };
export type EncoderSettings = {
  codec: string; width: number; height: number; bitrate: number; framerate: number;
  latencyMode: 'realtime'; bitrateMode: 'variable'; contentHint: 'text' | 'motion';
  /** Only to ask whether there is a hardware encoder */
  hardwareAcceleration?: 'prefer-hardware';
};
export type EncoderLike = {
  readonly encodeQueueSize: number;
  configure(config: EncoderSettings): void;
  encode(frame: unknown, options: { keyFrame: boolean }): void;
  close(): void;
};
export type EncodeEnv = {
  supported(config: EncoderSettings): Promise<boolean>;
  encoder(init: EncoderInit): EncoderLike;
  /** A frame made from a canvas. Closed by the caller after `encode` */
  frame(source: CanvasImageSource, timestampUs: number): { close(): void };
};

type WebCodecs = {
  VideoEncoder?: {
    new (init: EncoderInit): EncoderLike;
    isConfigSupported(config: EncoderSettings): Promise<{ supported?: boolean }>;
  };
  VideoFrame?: new (source: CanvasImageSource, init: { timestamp: number }) => { close(): void };
};

/** The WebCodecs of this page, or null */
export function webEncodeEnv(scope: WebCodecs = globalThis as unknown as WebCodecs): EncodeEnv | null {
  const Encoder = scope.VideoEncoder;
  const Frame = scope.VideoFrame;
  if (!Encoder || !Frame) return null;
  return {
    supported: async (config) => (await Encoder.isConfigSupported(config)).supported === true,
    encoder: (init) => new Encoder(init),
    frame: (source, timestamp) => new Frame(source, { timestamp }),
  };
}

export function encoderSettings(codec: VideoCodec, width: number, height: number, bitrate: number, fps: number, source: ScreenSource): EncoderSettings {
  return {
    codec: webCodec(codec), width, height, bitrate, framerate: fps,
    latencyMode: 'realtime', bitrateMode: 'variable',
    // A slow screen share is mostly text; a fast one and the camera are moving pictures
    contentHint: source === 'screen' && fps <= 5 ? 'text' : 'motion',
  };
}

/** A size 4:2:0 video can carry: both sides even */
export function evenSize(size: { w: number; h: number }): { w: number; h: number } {
  return { w: Math.max(2, size.w & ~1), h: Math.max(2, size.h & ~1) };
}

/** An encoder that gives out nothing this long after a frame went in is broken */
export const ENCODE_TIMEOUT_MS = 3000;

/**
 * WebKitGTK (2.52) reads the bitrate as bits per frame, so it sends fps times what was asked, which would be more
 * data than images. Where the engine may do that (`perFrameBitrate`), an encoder whose frames average more than
 * this many times the size the bitrate allows is asked for less, down to 1 / fps of the target.
 * Chromium overshoots for a while on hard pictures and keeps the target.
 */
const OVERSHOOT = 1.5;
/** Seconds of frames averaged before judging */
const OVERSHOOT_WINDOW_S = 2;

async function probe(env: EncodeEnv, codec: VideoCodec): Promise<boolean> {
  const config = encoderSettings(codec, 320, 180, 500_000, 5, 'screen');
  if (!(await env.supported(config))) return false;
  const canvas = document.createElement('canvas');
  canvas.width = config.width;
  canvas.height = config.height;
  canvas.getContext('2d')?.fillRect(0, 0, config.width, config.height);
  let encoder: EncoderLike | null = null;
  try {
    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ENCODE_TIMEOUT_MS);
      const done = (ok: boolean) => { clearTimeout(timer); resolve(ok); };
      encoder = env.encoder({ output: (chunk) => done(chunk.byteLength > 0), error: () => done(false) });
      encoder.configure(config);
      const frame = env.frame(canvas, 0);
      try { encoder.encode(frame, { keyFrame: true }); }
      finally { frame.close(); }
    });
  } finally {
    try { (encoder as EncoderLike | null)?.close(); } catch { /* already closed */ }
  }
}

/** The codecs this device really encodes (one frame is encoded with each) */
export async function probeEncoders(env: EncodeEnv | null = webEncodeEnv()): Promise<VideoCodec[]> {
  if (!env) return [];
  const found: VideoCodec[] = [];
  for (const codec of VIDEO_CODECS) {
    try {
      if (await probe(env, codec)) found.push(codec);
    } catch {
      // Treated as unsupported
    }
  }
  return found;
}

/**
 * The codecs in the order of what they cost in CPU and battery, as the Android screen encoder orders them
 * (ScreenVideoRules.kt): VP9 then VP8 in hardware, then VP8 before VP9 in software
 */
export async function probeEncodersByCost(env: EncodeEnv): Promise<VideoCodec[]> {
  const found = await probeEncoders(env);
  const hardware: VideoCodec[] = [];
  for (const codec of found) {
    const config = { ...encoderSettings(codec, 1280, 720, 1_200_000, 5, 'camera'), hardwareAcceleration: 'prefer-hardware' as const };
    if (await env.supported(config).catch(() => false)) hardware.push(codec);
  }
  return [...new Set([...hardware, ...[...found].reverse()])];
}

export type VideoOutgoingDeps = {
  env: EncodeEnv;
  now: () => number;
  /** One encoded frame. `matrix` is the color matrix of the encoder, when it says it */
  onPacket: (data: Uint8Array, key: boolean, codec: VideoCodec, matrix?: VideoMatrix) => void;
  /** The encoder does not work (the fixed reason is only for the log) */
  onFail: (reason: string) => void;
  /** The engine may read the bitrate as bits per frame (WebKitGTK) */
  perFrameBitrate?: boolean;
};

/** The encoder of one capture. A change of its settings starts again with a key frame */
export class VideoOutgoing {
  #encoder: EncoderLike | null = null;
  #settings = '';
  /** When the oldest frame went in with nothing coming out since */
  #silentSince: number | null = null;
  /** The share of the target bitrate the encoder is asked for */
  #scale = 1;
  /** Delta frames since the last judgement */
  #frames = 0;
  #bytes = 0;
  /** Said once by the encoder, needed with every key frame */
  #matrix: VideoMatrix | undefined;

  constructor(private readonly deps: VideoOutgoingDeps) {}

  /** The encoder still has frames to work on */
  get busy(): boolean {
    return (this.#encoder?.encodeQueueSize ?? 0) > 1;
  }

  /** Gives up on an encoder that has stopped giving output */
  check(): boolean {
    if (this.#silentSince === null || this.deps.now() - this.#silentSince < ENCODE_TIMEOUT_MS) return true;
    return this.#fail('no_output');
  }

  /** Encodes a picture drawn on `source`. Returns false when the encoder has failed */
  encode(source: CanvasImageSource, codec: VideoCodec, target: EncoderSettings, key: boolean): boolean {
    if (!this.check()) return false;
    const now = this.deps.now();
    try {
      const settings = { ...target, bitrate: Math.round(target.bitrate * Math.max(1 / target.framerate, this.#scale)) };
      const want = JSON.stringify(settings);
      let fresh = false;
      if (!this.#encoder || this.#settings !== want) {
        this.close();
        const made: EncoderLike = this.deps.env.encoder({
          output: (chunk, metadata) => {
            if (this.#encoder !== made) return;
            this.#silentSince = null;
            this.#matrix = readMatrix(metadata?.decoderConfig?.colorSpace?.matrix) ?? this.#matrix;
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            if (chunk.type === 'delta' && this.deps.perFrameBitrate) this.#judge(data.length, target);
            this.deps.onPacket(data, chunk.type === 'key', codec, this.#matrix);
          },
          error: () => { if (this.#encoder === made) this.#fail('encode_error'); },
        });
        made.configure(settings);
        this.#encoder = made;
        this.#settings = want;
        fresh = true;
      }
      const frame = this.deps.env.frame(source, Math.round(now * 1000));
      try {
        this.#silentSince ??= now;
        this.#encoder.encode(frame, { keyFrame: key || fresh });
      } finally {
        frame.close();
      }
      return true;
    } catch {
      return this.#fail('encode_error');
    }
  }

  close(): void {
    const encoder = this.#encoder;
    this.#encoder = null;
    this.#settings = '';
    this.#silentSince = null;
    this.#frames = 0;
    this.#bytes = 0;
    this.#matrix = undefined;
    try { encoder?.close(); } catch { /* already closed by an error */ }
  }

  /** A new scale takes effect at the next frame, which starts the encoder again with a key frame */
  #judge(bytes: number, target: EncoderSettings): void {
    this.#bytes += bytes;
    this.#frames++;
    if (this.#frames < target.framerate * OVERSHOOT_WINDOW_S) return;
    const ratio = this.#bytes / this.#frames / (target.bitrate / 8 / target.framerate);
    this.#frames = 0;
    this.#bytes = 0;
    if (ratio > OVERSHOOT) this.#scale = Math.max(1 / target.framerate, this.#scale / ratio);
  }

  #fail(reason: string): false {
    this.close();
    this.deps.onFail(reason);
    return false;
  }
}
