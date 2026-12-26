import { FrameAssembler, parseChunk, sniffImageMime } from './protocol';
import type { ScreenCallPort, ScreenDataEvent, ScreenSharer, ScreenSource } from './types';
import { parseVideoChunk, SCREEN_VIDEO, type VideoCodec } from './video';
import { VideoIncoming, webDecodeEnv, type DecodeEnv } from './videoDecode';

export const SCREEN_FRAME = 'screen.frame';
export const SCREEN_STATE = 'screen.state';
export const SCREEN_QUERY = 'screen.query';
export const SCREEN_WATCH = 'screen.watch';
export const SHARER_TIMEOUT_MS = 10_000;
/** 画像の無い共有者・届きかけで止まった画像を待つ時間（ミリ秒） */
const NO_FRAME_MS = 1000;
const PARTIAL_FRAME_MS = 3000;
/** 同じ共有者の問い合わせの間隔と回数（画像が届くまで） */
const ASK_AGAIN_MS = 3000;
const MAX_ASKS = 5;
/** After a failure to show video, images only for this long. After the last step, for the rest of the call */
export const VIDEO_RETRY_AFTER_MS = [30_000, 120_000] as const;
/**
 * Failures of the way from the sharer (key frames that do not arrive) are counted apart, and are never for the rest
 * of the call: after the steps above, video is tried again this often
 */
export const LINK_RETRY_MS = 300_000;
const LINK_FAILURES: readonly string[] = ['no_key_frame', 'key_lost'];
/** Failures older than this are forgotten */
const VIDEO_FORGIVE_MS = 300_000;

/** 画像を待っている共有者: since から after の間に届かなければ、問い合わせる */
type Waiting = { since: number; after: number; asked: number; asks: number };

/** What the receiver needs to decode video */
export type ReceiverVideo = {
  /** null: this page has no WebCodecs */
  env?: DecodeEnv | null;
  requestKey?: (peer: string) => void;
  /** The codecs this device announces have changed after a failure */
  changed?: () => void;
};

/** 通話の参加者だけから映像を受ける。組み立て中も送信者ごとに一枚まで。 */
export class ScreenReceiver {
  sharers = $state.raw<ScreenSharer[]>([]);
  private assemblers = new Map<string, FrameAssembler>();
  private seen = new Map<string, number>();
  private waiting = new Map<string, Waiting>();
  private readonly env: DecodeEnv | null;
  private streams = new Map<string, VideoIncoming>();
  /** The number of the newest image of each sharer (video frames older than it are stale) */
  private imageF = new Map<string, number>();
  private supported: VideoCodec[] = [];
  private failures = 0;
  private linkFailures = 0;
  private failedAt = 0;
  private blockedUntil = 0;
  /** This device is showing someone's video */
  private watching = false;

  constructor(private call: ScreenCallPort, private now: () => number, private video: ReceiverVideo = {}) {
    this.env = video.env === undefined ? webDecodeEnv() : video.env;
  }

  /** The codecs this device can decode (found by the probe) */
  setSupported(codecs: readonly VideoCodec[]): void {
    this.supported = this.env ? [...codecs] : [];
  }

  /** The codecs to announce. Empty while video has failed here */
  codecs(): VideoCodec[] {
    return this.now() < this.blockedUntil ? [] : this.supported;
  }

  /** Video is decoded only while this device shows it */
  setWatching(on: boolean): void {
    if (on === this.watching) return;
    this.watching = on;
    for (const stream of this.streams.values()) {
      if (on) stream.resume();
      else stream.suspend();
    }
  }

  /** Checks the waits of the video decoders (called every second) */
  tick(): void {
    for (const stream of this.streams.values()) if (this.watching) stream.tick();
  }

  event(name: string, e: ScreenDataEvent): void {
    if (!this.call.joined || !this.call.participants.some((p) => !p.self && p.peer === e.peer && p.userId === e.userId)) return;
    if (name === SCREEN_STATE) {
      const payload = e.payload;
      if (!payload || typeof payload !== 'object' || !('on' in payload) || typeof payload.on !== 'boolean') return;
      if (!payload.on) { this.remove(e.peer); return; }
      const source: ScreenSource = 'source' in payload && payload.source === 'camera' ? 'camera' : 'screen';
      this.touch(e, source);
      const stream = this.watching ? this.streams.get(e.peer) : undefined;
      stream?.heard();
      if ('vq' in payload && Number.isSafeInteger(payload.vq)) stream?.noteSent(payload.vq as number);
    } else if (name === SCREEN_FRAME) {
      const chunk = parseChunk(e.payload);
      if (!chunk) return;
      this.touch(e);
      let assembler = this.assemblers.get(e.peer);
      if (!assembler) this.assemblers.set(e.peer, (assembler = new FrameAssembler()));
      const b64 = assembler.push(chunk);
      // かけらが届き続けている間は待つ（遅い回線で、届きかけを替えない）
      if (!b64) { this.waitFor(e.peer, PARTIAL_FRAME_MS); return; }
      const mime = sniffImageMime(b64);
      if (!mime) return;
      const stream = this.streams.get(e.peer);
      // An image that was sent before the video now showing is out of date
      if (stream && chunk.f < stream.lastF) return;
      this.imageF.set(e.peer, chunk.f);
      this.closeStream(e.peer);
      this.waiting.delete(e.peer);
      this.sharers = this.sharers.map((s) => s.peer === e.peer ? { ...s, dataUrl: `data:${mime};base64,${b64}`, video: null, lastSeen: this.now() } : s);
    } else if (name === SCREEN_VIDEO) {
      this.videoChunk(e);
    }
  }

  private videoChunk(e: ScreenDataEvent): void {
    const chunk = parseVideoChunk(e.payload);
    if (!chunk) return;
    this.touch(e);
    if (!this.env || chunk.f <= (this.imageF.get(e.peer) ?? -1)) return;
    let stream = this.streams.get(e.peer);
    if (!this.watching) {
      if (stream) stream.missed = true;
      return;
    }
    if (!this.codecs().includes(chunk.c)) return;
    if (!stream) {
      stream = new VideoIncoming({
        env: this.env,
        now: this.now,
        requestKey: () => this.video.requestKey?.(e.peer),
        onPaint: () => this.painted(e.peer),
        onFail: (reason) => this.failed(e.peer, reason),
        hidden: () => globalThis.document?.visibilityState === 'hidden',
      });
      this.streams.set(e.peer, stream);
    }
    if (!this.sharers.some((s) => s.peer === e.peer && s.video)) this.waitFor(e.peer, PARTIAL_FRAME_MS);
    stream.push(chunk);
  }

  /** The first frame replaces the image or the empty place. Later frames are drawn by the surface itself */
  private painted(peer: string): void {
    const stream = this.streams.get(peer);
    const sharer = this.sharers.find((s) => s.peer === peer);
    if (!stream || !sharer) return;
    this.waiting.delete(peer);
    if (this.now() - this.failedAt > VIDEO_FORGIVE_MS) this.failures = this.linkFailures = 0;
    if (sharer.video === stream.surface && sharer.dataUrl === null) return;
    this.sharers = this.sharers.map((s) => s.peer === peer ? { ...s, video: stream.surface, dataUrl: null, lastSeen: this.now() } : s);
  }

  private failed(peer: string, reason: string): void {
    console.warn(`[call] screen: cannot show the video, asking for images: ${reason}`);
    this.failedAt = this.now();
    const link = LINK_FAILURES.includes(reason);
    const count = link ? ++this.linkFailures : ++this.failures;
    const until = this.failedAt + (VIDEO_RETRY_AFTER_MS[count - 1] ?? (link ? LINK_RETRY_MS : Infinity));
    this.blockedUntil = Math.max(this.blockedUntil, until);
    // The codecs are withdrawn from every sharer, so every stream ends (the last pictures stay until images arrive)
    for (const p of new Set([peer, ...this.streams.keys()])) {
      this.closeStream(p);
      this.waiting.set(p, { since: this.failedAt, after: NO_FRAME_MS, asked: -Infinity, asks: 0 });
    }
    this.video.changed?.();
  }

  private closeStream(peer: string): void {
    this.streams.get(peer)?.close();
    this.streams.delete(peer);
  }

  private touch(e: ScreenDataEvent, source?: ScreenSource): void {
    const at = this.now();
    this.seen.set(e.peer, at);
    const old = this.sharers.find((s) => s.peer === e.peer);
    if (!old) {
      this.sharers = [...this.sharers, { peer: e.peer, userId: e.userId, source: source ?? 'screen', dataUrl: null, lastSeen: at }];
      this.waitFor(e.peer, NO_FRAME_MS);
    } else if (source && source !== old.source) {
      this.assemblers.delete(e.peer);
      this.closeStream(e.peer);
      this.waitFor(e.peer, NO_FRAME_MS);
      this.sharers = this.sharers.map((s) => s.peer === e.peer ? { ...s, source, dataUrl: null, video: null, lastSeen: at } : s);
    }
  }

  private waitFor(peer: string, after: number): void {
    const w = this.waiting.get(peer);
    this.waiting.set(peer, { since: this.now(), after, asked: w?.asked ?? -Infinity, asks: w?.asks ?? 0 });
  }

  /** 待っても画像の届かない共有者がいれば true（問い合わせたことにする） */
  missing(): boolean {
    const at = this.now();
    let ask = false;
    for (const w of this.waiting.values()) {
      if (at - w.since < w.after || at - w.asked < ASK_AGAIN_MS || w.asks >= MAX_ASKS) continue;
      w.asked = at;
      w.asks += 1;
      ask = true;
    }
    return ask;
  }

  sync(): void {
    const peers = new Map(this.call.participants.filter((p) => !p.self).map((p) => [p.peer, p.userId]));
    for (const s of this.sharers) if (!this.call.joined || peers.get(s.peer) !== s.userId) this.remove(s.peer);
  }

  expire(): void {
    const at = this.now();
    for (const [peer, seen] of this.seen) if (at - seen > SHARER_TIMEOUT_MS) this.remove(peer);
  }

  private remove(peer: string): void {
    this.sharers = this.sharers.filter((s) => s.peer !== peer);
    this.assemblers.delete(peer);
    this.seen.delete(peer);
    this.waiting.delete(peer);
    this.closeStream(peer);
    this.imageF.delete(peer);
  }

  clear(): void {
    this.sharers = [];
    this.assemblers.clear();
    this.seen.clear();
    this.waiting.clear();
    for (const stream of this.streams.values()) stream.close();
    this.streams.clear();
    this.imageF.clear();
    // Another call gets a fresh chance at video
    this.failures = 0;
    this.linkFailures = 0;
    this.blockedUntil = 0;
  }
}
