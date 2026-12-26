/**
 * Video codec frames of screen and camera sharing (`screen.video`, `screen.key`). Pure: no DOM, no WebCodecs.
 *
 * - A receiver says which codecs it can decode with `codecs` of `screen.watch`. Without it, it gets images (`screen.frame`).
 * - `screen.video` is `{ f, q, k, c, m?, i, n, d }`: `f` is the frame number shared with `screen.frame` (it only grows),
 *   `q` counts the video frames of a sender with no holes, `k` is 1 for a key frame, `c` is the codec, and `i`/`n`/`d`
 *   split the base64 of one encoded frame like `screen.frame`. `m` (key frames) is the YUV matrix the sender encoded
 *   with: Chromium encodes with BT.601 and does not put it where its decoder looks, so it assumes BT.709 unless told.
 * - `screen.key` `{ to }` asks the sharer `to` for a key frame.
 */
import { MAX_CHUNKS, CHUNK_CHARS } from './protocol';

export const SCREEN_VIDEO = 'screen.video';
/**
 * A larger frame is not sent. The server drops video for a receiver with more than 32 messages waiting, so one
 * frame has to stay under that (the desktop bridge takes 128, `MAX_CALL_EVENTS_IN_FLIGHT` in chat_bridge.rs)
 */
export const VIDEO_MAX_CHUNKS = 24;
export const SCREEN_KEY = 'screen.key';

export type VideoCodec = 'vp9' | 'vp8';
/** In order of preference */
export const VIDEO_CODECS: readonly VideoCodec[] = Object.freeze(['vp9', 'vp8']);

/** The WebCodecs codec string. The VP9 level (4.0) covers up to 1080p */
export function webCodec(codec: VideoCodec): string {
  return codec === 'vp9' ? 'vp09.00.40.08' : 'vp8';
}

export function isVideoCodec(v: unknown): v is VideoCodec {
  return v === 'vp9' || v === 'vp8';
}

/** The codecs named in a signal. Unknown names are ignored */
export function readCodecs(v: unknown): VideoCodec[] {
  return Array.isArray(v) ? VIDEO_CODECS.filter((c) => v.includes(c)) : [];
}

export type VideoMatrix = 'smpte170m' | 'bt709' | 'bt470bg';

export function readMatrix(v: unknown): VideoMatrix | undefined {
  return v === 'smpte170m' || v === 'bt709' || v === 'bt470bg' ? v : undefined;
}

export type VideoChunk = { f: number; q: number; k: 0 | 1; c: VideoCodec; m?: VideoMatrix; i: number; n: number; d: string };

/** A chunk of one frame may not be longer than this (checked on receive) */
const MAX_PAYLOAD_CHARS = 64 * 1024;

export function splitVideo(head: { f: number; q: number; key: boolean; codec: VideoCodec; matrix?: VideoMatrix }, b64: string, chunkChars: number = CHUNK_CHARS): VideoChunk[] {
  const n = Math.max(1, Math.ceil(b64.length / chunkChars));
  const out: VideoChunk[] = [];
  const color = head.key && head.matrix ? { m: head.matrix } : {};
  for (let i = 0; i < n; i++) out.push({ f: head.f, q: head.q, k: head.key ? 1 : 0, c: head.codec, ...color, i, n, d: b64.slice(i * chunkChars, (i + 1) * chunkChars) });
  return out;
}

export function parseVideoChunk(p: unknown): VideoChunk | null {
  if (typeof p !== 'object' || p === null) return null;
  const { f, q, k, c, m, i, n, d } = p as Record<string, unknown>;
  if (!Number.isSafeInteger(f) || !Number.isSafeInteger(q) || (k !== 0 && k !== 1) || !isVideoCodec(c)) return null;
  if (!Number.isInteger(i) || !Number.isInteger(n) || typeof d !== 'string') return null;
  const ii = i as number;
  const nn = n as number;
  if (nn < 1 || nn > MAX_CHUNKS || ii < 0 || ii >= nn || d.length === 0 || d.length > MAX_PAYLOAD_CHARS) return null;
  const matrix = readMatrix(m);
  return { f: f as number, q: q as number, k, c, ...(matrix ? { m: matrix } : {}), i: ii, n: nn, d };
}

export type VideoFrameData = { f: number; q: number; key: boolean; codec: VideoCodec; matrix?: VideoMatrix; data: string };

/** A missing frame is waited for this long (frames sent together can arrive out of order) */
export const VIDEO_GAP_MS = 300;
/** An incomplete frame that gets no new chunk for this long is treated as lost */
export const VIDEO_PARTIAL_MS = 1500;
/** The same for the frame number told in `screen.state`, which travels apart from the frames */
export const VIDEO_TAIL_MS = 1000;
/** Frames held while waiting for an earlier one */
const MAX_HELD = 16;
const MAX_PARTIALS = 16;

/**
 * `at` is when the last new chunk arrived. `passed`: something the sender sent later has arrived since. A sender's
 * messages keep their order, so a frame that stays incomplete then has had chunks dropped on the way
 */
type Partial = { q: number; key: boolean; codec: VideoCodec; matrix?: VideoMatrix; parts: (string | undefined)[]; count: number; at: number; passed: boolean };

/**
 * Puts the chunks of one sender back together and gives out whole frames in sequence order, starting from a key frame.
 * A hole in the sequence sets `needKey`: nothing but a key frame is given out until one arrives.
 */
export class VideoOrder {
  #partials = new Map<number, Partial>();
  #held = new Map<number, VideoFrameData>();
  #lastQ: number | null = null;
  #lastF = -1;
  #gapSince: number | null = null;
  #tail: { q: number; since: number } | null = null;
  #lostKeys = 0;
  /** A key frame is needed before anything can be decoded */
  needKey = true;

  /** The number of the newest frame given out (-1 when none) */
  get lastF(): number {
    return this.#lastF;
  }

  /** A key frame is partly here and its chunks are still coming (a large one can take seconds on a slow link) */
  receivingKey(now: number): boolean {
    for (const p of this.#partials.values()) if (p.key && now - p.at < VIDEO_PARTIAL_MS) return true;
    return false;
  }

  /** Key frames in a row of which only a part arrived */
  get lostKeys(): number {
    return this.#lostKeys;
  }

  /** Something the sender sent after the chunks of the frames before `f` has arrived */
  passed(f = Infinity): void {
    for (const [at, p] of this.#partials) if (at < f) p.passed = true;
  }

  push(c: VideoChunk, now: number): VideoFrameData[] {
    if (c.f <= this.#lastF) return [];
    this.passed(c.f);
    let p = this.#partials.get(c.f);
    if (!p || p.parts.length !== c.n) {
      p = { q: c.q, key: c.k === 1, codec: c.c, matrix: c.m, parts: new Array(c.n), count: 0, at: now, passed: false };
      this.#partials.set(c.f, p);
      if (this.#partials.size > MAX_PARTIALS) this.#discard(Math.min(...this.#partials.keys()));
    }
    if (p.parts[c.i] === undefined) {
      p.parts[c.i] = c.d;
      p.count++;
      p.at = now;
      p.passed = false;
    }
    if (p.count < p.parts.length) return [];
    this.#partials.delete(c.f);
    return this.#complete({ f: c.f, q: p.q, key: p.key, codec: p.codec, matrix: p.matrix, data: p.parts.join('') }, now);
  }

  #complete(frame: VideoFrameData, now: number): VideoFrameData[] {
    const last = this.#lastQ;
    // A completed key frame is newer than anything given out (`f` only grows), even if the sender restarted `q`
    if (frame.key) {
      const out: VideoFrameData[] = [];
      this.needKey = false;
      this.#lostKeys = 0;
      this.#gapSince = null;
      this.#take(frame, out);
      this.#drain(out);
      this.#mark(now);
      return out;
    }
    // A delta frame can overtake its key frame, so keep it even while a key frame is needed
    if (!this.needKey && last !== null && frame.q <= last) return [];
    this.#held.set(frame.q, frame);
    if (this.#held.size > MAX_HELD) {
      this.#held.delete(Math.min(...this.#held.keys()));
      this.needKey = true;
    }
    const out: VideoFrameData[] = [];
    if (!this.needKey) this.#drain(out);
    this.#mark(now);
    return out;
  }

  #take(frame: VideoFrameData, out: VideoFrameData[]): void {
    out.push(frame);
    this.#lastQ = frame.q;
    this.#lastF = frame.f;
    for (const [q, held] of this.#held) if (q <= frame.q || held.f <= frame.f) this.#held.delete(q);
    for (const f of this.#partials.keys()) if (f <= frame.f) this.#partials.delete(f);
    if (this.#tail && (frame.key || frame.q >= this.#tail.q)) this.#tail = null;
  }

  #drain(out: VideoFrameData[]): void {
    for (let next = this.#held.get(this.#lastQ! + 1); next; next = this.#held.get(this.#lastQ! + 1)) {
      this.#held.delete(next.q);
      this.#take(next, out);
    }
  }

  #mark(now: number): void {
    if (this.needKey || this.#held.size === 0) this.#gapSince = null;
    else this.#gapSince ??= now;
  }

  /** The sender says the newest frame it sent is `q`. Frames that never arrive are found by this */
  noteSent(q: number, now: number): void {
    if (this.needKey || this.#lastQ === null || q <= this.#lastQ) return;
    if (!this.#tail || q > this.#tail.q) this.#tail = { q, since: this.#tail?.since ?? now };
  }

  /** Gives up on a missing frame. Returns the time until the next check (null when nothing is being waited for) */
  check(now: number): number | null {
    let next: number | null = null;
    const soon = (ms: number) => { next = next === null ? ms : Math.min(next, ms); };
    // While nothing at all arrives (a stalled link), the rest of an incomplete frame may still come
    for (const [f, p] of this.#partials) {
      const left = p.at + VIDEO_PARTIAL_MS - now;
      if (left > 0) soon(left);
      else if (p.passed) {
        this.#discard(f);
        this.#requireKey();
      }
    }
    if (this.needKey) return next;
    const wait = (since: number, limit: number) => {
      const left = since + limit - now;
      if (left <= 0) this.#requireKey();
      else soon(left);
    };
    // A frame that is still arriving is not missing, so the other waits do not count while there is one
    if (this.#partials.size === 0) {
      if (this.#gapSince !== null) wait(this.#gapSince, VIDEO_GAP_MS);
      if (this.#tail) wait(this.#tail.since, VIDEO_TAIL_MS);
    }
    return next;
  }

  /** Drops an incomplete frame */
  #discard(f: number): void {
    if (this.#partials.get(f)?.key) this.#lostKeys++;
    this.#partials.delete(f);
  }

  /** Frames held for later stay: they may follow a key frame that is on its way */
  #requireKey(): void {
    this.needKey = true;
    this.#gapSince = null;
    this.#tail = null;
  }

  /** Forgets the stream and waits for a key frame. Older frames stay ignored */
  reset(): void {
    this.#partials.clear();
    this.#held.clear();
    this.#lastQ = null;
    this.#gapSince = null;
    this.#tail = null;
    this.#lostKeys = 0;
    this.needKey = true;
  }
}
