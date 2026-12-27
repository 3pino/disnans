/**
 * 画面（web の取り込み・ネイティブのフレーム）を、通話へ分割して送る（送信側）。
 * 状態（screen.state）・問い合わせ（screen.query）は送らない（エンジンが送る）。
 * 通話の対象の判定・停止の権限は持たない。ストリームのトラックも止めない（エンジンが持つ）。
 */
import { AppError } from '../../errors';
import type { ScreenCallPort, ScreenFrame, ScreenSettingsPort, ScreenSource, ScreenVideoFrame } from './types';
import { encodeFrame, fitSize } from './codec';
import { CHUNK_CHARS, splitFrame } from './protocol';
import { BACKLOG_LIMIT, QUALITY_PRESETS, SERVER_BUDGET_KBPS, frameWeight, nextInterval, resendAfter, tuneQuality } from './pacing';
import { frameDiff, framePeakDiff, isBlankFrame, isChanged, shouldSend } from './diff';
import type { AudienceState } from './watch';
import type { VideoTarget } from './source';
import { SCREEN_VIDEO, VIDEO_MAX_CHUNKS, splitVideo, type VideoCodec, type VideoMatrix } from './video';
import { VideoOutgoing, encoderSettings, evenSize, type EncodeEnv } from './videoEncode';

/** 途中で打ち切った画像を、短い間隔で再送する回数（上限を超える大きさの画像を送り続けない） */
const MAX_CUT_RESENDS = 3;
/** 見る人がいないときに様子を見る間隔（ミリ秒） */
const IDLE_MS = 1000;
/** 動画がまだ始まっていない（videoWidth が 0）ときのやり直しの間隔（ミリ秒） */
const VIDEO_WAIT_MS = 100;
/** 送信待ちが減るのを待つ間隔（ミリ秒） */
const BACKLOG_RETRY_MS = 30;
const VIDEO_MAX_CHARS = VIDEO_MAX_CHUNKS * CHUNK_CHARS;
/** Frames too large to send, one after another, before the share falls back to images */
export const OVERSIZE_GIVE_UP = 3;
/** The smallest share of the width and height a too large picture is shrunk to */
const LEAST_VIDEO_SIZE = 0.25;
/** A shrunk picture tries its full size again this often */
export const FULL_SIZE_RETRY_MS = 60_000;
/** 取り込みが続けて失敗したとみなす時間（ミリ秒） */
const VIDEO_STALL_MS = 5000;
/** 変化の判定に使う縮小画像の大きさ */
const DIFF_W = 64;
const DIFF_H = 36;
/** At most one requested key frame in this time (they are large) */
export const KEY_COOLDOWN_MS = 1000;
/** Video frames encoded after the picture changed, to sharpen it */
const SETTLE_FRAMES = 2;

/** call.emit のイベント名（送信側が使う唯一のイベント） */
export const EVENT_FRAME = 'screen.frame';

/** 取り込みの 1 枚（<video> か ImageCapture の結果） */
type Grabbed = { source: CanvasImageSource; w: number; h: number; close?: () => void };
type ImageCaptureLike = { grabFrame(): Promise<ImageBitmap> };
type TuneState = { quality: number; scale: number };

const ALWAYS_WATCHED: AudienceState = { wanted: true, supported: false };

// Native と JS の取得を切り替えても、同じ peer の番号を 0 へ戻さない。
let lastFrameId = Date.now();
function nextFrameId(): number { return (lastFrameId = Math.max(lastFrameId + 1, Date.now())); }
// Video frames count from one sender to the next without holes (a receiver reads a hole as a lost frame)
let lastVideoSeq = -1;
/** Video that stops for this long has its last frame number told at once, so that a viewer who missed it asks again */
const TAIL_ANNOUNCE_MS = 400;

function toBase64(data: Uint8Array): string {
  let s = '';
  for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(s);
}

export type ScreenSenderDeps = {
  call: ScreenCallPort;
  settings: ScreenSettingsPort;
  /** 送れない・取れないと通知する（固定の理由の文字列のみ。例外の文言やトラック名は渡さない） */
  onStall: (reason: string) => void;
  onTune?: (value: Readonly<TuneState>) => void;
  now?: () => number;
  /** 見ている人がいるか（省くと、いつもいて、古い版とみなす）。いない間は、取り込みも画像にする処理もしない */
  audience?: () => AudienceState;
  /** What is captured (the camera is always moving pictures) */
  kind?: ScreenSource;
  /** The video every viewer can take (null or omitted: images) */
  video?: () => VideoTarget | null;
  /** WebCodecs, for a web capture */
  encodeEnv?: EncodeEnv | null;
  /** That encoder may read the bitrate as bits per frame (WebKitGTK) */
  perFrameBitrate?: boolean;
  /** The longest video frame (base64 characters) this call can take at once */
  maxVideoChars?: number;
  /** The encoder of the web capture does not work */
  onVideoFail?: (reason: string) => void;
  /** No video frame for a moment after some were sent: tell the newest number */
  onVideoQuiet?: () => void;
  /** A capture that encodes (Linux): ask it for a key frame, or tell it to wait */
  keyframe?: () => void;
  hold?: (on: boolean) => void;
};

export class ScreenSender {
  readonly #deps: ScreenSenderDeps;
  readonly #call: ScreenCallPort;
  readonly #settings: ScreenSettingsPort;
  readonly #onStall: (reason: string) => void;
  readonly #onTune?: (value: Readonly<TuneState>) => void;
  readonly #now: () => number;
  readonly #audience: () => AudienceState;

  #video: HTMLVideoElement | null = null;
  #stream: MediaStream | null = null;
  #imageCapture: ImageCaptureLike | null = null;
  #canvas: HTMLCanvasElement | null = null;
  #diffCanvas: HTMLCanvasElement | null = null;
  #active = false;
  /** 送信側の世代（stop のたびに進む）。古い非同期の続きは何もしない */
  #epoch = 0;
  #mode: 'none' | 'web' | 'native' = 'none';
  #timer: ReturnType<typeof setTimeout> | null = null;
  #ticking = false;
  #tickEpoch = -1;

  #tuned: TuneState = { quality: 0.6, scale: 1 };
  #lastDiff: Uint8ClampedArray | null = null;
  #lastSentAt = 0;
  #lastGrabAt = 0;
  #startedAt = 0;
  #audienceKey = '';
  #stallReported = false;
  /** web の取り込みを止めている（送る相手がいない） */
  #idle = false;
  /** 変化の後の再送がまだ */
  #settling = false;
  /** 続けて途中で打ち切った回数 */
  #cuts = 0;

  #pendingNative: ScreenFrame | null = null;
  #pendingChanged = false;
  #lastNative: ScreenFrame | null = null;
  #nativeTimer: ReturnType<typeof setTimeout> | null = null;
  #nativeNextAt = 0;
  #resendTimer: ReturnType<typeof setTimeout> | null = null;

  #outgoing: VideoOutgoing | null = null;
  /** The codec of the frames being made (null: images) */
  #codec: VideoCodec | null = null;
  /** A viewer needs a key frame */
  #wantKey = false;
  /** A frame was encoded and not sent, so only a key frame can follow */
  #broken = false;
  /** The capture is starting to encode, so its first frame (a key frame) answers any request (native) */
  #starting = false;
  #lastKeyAt = -Infinity;
  /** The share of the width and height encoded, below 1 after frames too large to send (web) */
  #videoScale = 1;
  #shrunkAt = 0;
  #videoSize = '';
  /** Frames too large to send, one after another */
  #oversized = 0;
  #settle = 0;
  #sentSeq: number | null = null;
  #keyTimer: ReturnType<typeof setTimeout> | null = null;
  #holdTimer: ReturnType<typeof setTimeout> | null = null;
  #tailTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: ScreenSenderDeps) {
    this.#deps = deps;
    this.#call = deps.call;
    this.#settings = deps.settings;
    this.#onStall = deps.onStall;
    this.#onTune = deps.onTune;
    this.#now = deps.now ?? (() => Date.now());
    this.#audience = deps.audience ?? (() => ALWAYS_WATCHED);
  }

  /** 画面の映像（取り込み用。見せない・音は無い）。取り込みが無いときは null */
  get video(): HTMLVideoElement | null {
    return this.#video;
  }

  /**
   * web の取り込みを始める。映像を置く要素を作り、送りの周期を始める。
   * stream の停止はしない（エンジンが持つ）。
   */
  startWeb(stream: MediaStream): HTMLVideoElement {
    this.#halt();
    const video = document.createElement('video');
    video.className = 'screenshare-capture-video';
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('aria-hidden', 'true');
    video.setAttribute('style', 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none');
    video.srcObject = stream;
    document.body.append(video);
    void Promise.resolve(video.play()).catch(() => {
      if (this.#active && this.#video === video) this.#onStall('video_play_failed');
    });
    this.#video = video;
    this.#stream = stream;
    this.#imageCapture = null;
    this.#mode = 'web';
    this.#active = true;
    this.#startedAt = this.#now();
    this.#lastGrabAt = 0;
    this.#resetTuning();
    this.#scheduleTick(0);
    return video;
  }

  /** ネイティブの取得の送りを始める（エンジンが、ネイティブで共有を始めたときに一度だけ呼ぶ） */
  startNative(): void {
    this.#halt();
    this.#mode = 'native';
    this.#active = true;
    this.#resetTuning();
  }

  /** ネイティブの取得のフレームを送る（予算の間隔で。送れない間に来た古いものは捨てる）。startNative のあいだだけ */
  offerNative(frame: ScreenFrame): void {
    if (this.#mode !== 'native' || !this.#active) return;
    // 取得側の生存確認の再送（同じ画像）は数えない。再送する間隔は、ここで決める
    if (this.#lastNative?.data === frame.data) return;
    this.#lastNative = frame;
    // While video is sent, the images are only for the own preview
    if (!this.#target()) this.#queueNative(frame, true);
  }

  /** A video frame encoded by the capture. startNative only */
  offerEncoded(frame: ScreenVideoFrame): void {
    if (this.#mode !== 'native' || !this.#active) return;
    if (!this.#call.joined) {
      this.stop();
      this.#onStall('left_call');
      return;
    }
    this.#starting = false;
    if (this.#target()?.codec !== frame.codec || !this.#call.listed || !this.#hasAudience()) {
      this.#broken = true;
      return;
    }
    if (this.#broken && !frame.key) {
      this.#askCaptureForKey();
      return;
    }
    if (frame.data.length > this.#maxVideoChars) {
      if (this.#dropTooLarge()) this.#askCaptureForKey();
      return;
    }
    try {
      this.#emitVideo(frame.data, frame.key, frame.codec, frame.matrix);
    } catch {
      this.stop();
      this.#onStall('send_failed');
      return;
    }
    if ((this.#call.bufferedAmount ?? 0) > BACKLOG_LIMIT) this.#holdCapture();
  }

  /** A viewer asked for a key frame */
  requestKey(): void {
    if (!this.#active || !this.#target()) return;
    if (this.#mode === 'native') this.#askCaptureForKey();
    else {
      this.#wantKey = true;
      if (!this.#inFlight()) this.#scheduleTick(0);
    }
  }

  /** The viewers can take other video than before (or none): send the current picture the new way */
  videoChanged(): void {
    if (!this.#active) return;
    this.#sentSeq = null;
    if (this.#mode === 'web') {
      this.#audienceKey = '';
      if (!this.#inFlight()) this.#scheduleTick(0);
    } else if (this.#mode === 'native') {
      this.#starting = this.#target() !== null;
      if (this.#resendTimer !== null) clearTimeout(this.#resendTimer);
      this.#resendTimer = null;
      this.#pendingNative = null;
      if (!this.#target() && this.#lastNative && this.#hasAudience()) this.#queueNative(this.#lastNative, true);
    }
  }

  /** The number of the last video frame sent (null while images are sent) */
  get videoSeq(): number | null {
    return this.#target() ? this.#sentSeq : null;
  }

  /** 取得側を止めたので、覚えている画像は古くなる。再開したら、取得側の新しい 1 枚を送る */
  dropNative(): void {
    if (this.#resendTimer !== null) clearTimeout(this.#resendTimer);
    this.#resendTimer = null;
    this.#pendingNative = null;
    this.#lastNative = null;
  }

  /** 見る人が増えた・問い合わせが来た: 共有中なら、画面をすぐに送り直す */
  announce(): void {
    if (!this.#active) return;
    if (this.#target()) {
      this.requestKey();
      return;
    }
    if (this.#mode === 'web') {
      this.#audienceKey = '';
      if (!this.#inFlight()) this.#scheduleTick(0);
    } else if (this.#mode === 'native' && this.#lastNative && this.#hasAudience()) {
      this.#audienceKey = '';
      this.#queueNative(this.#lastNative, true);
    }
  }

  /** 今の画質の調整（ネイティブの取得へ渡すのはエンジンの役目） */
  get tuned(): Readonly<TuneState> {
    return this.#tuned;
  }

  /** 送りを止める（タイマー・取り込みの要素・保留のフレームを捨てる）。ストリームは止めない */
  stop(): void {
    this.#halt();
  }

  // ---- 内部 ----

  #halt(): void {
    this.#epoch++;
    this.#active = false;
    this.#mode = 'none';
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#nativeTimer !== null) clearTimeout(this.#nativeTimer);
    this.#nativeTimer = null;
    this.dropNative();
    this.#idle = false;
    this.#settling = false;
    this.#cuts = 0;
    this.#lastDiff = null;
    this.#outgoing?.close();
    this.#outgoing = null;
    this.#codec = null;
    this.#wantKey = false;
    this.#broken = false;
    this.#starting = false;
    this.#videoScale = 1;
    this.#videoSize = '';
    this.#oversized = 0;
    this.#settle = 0;
    this.#sentSeq = null;
    if (this.#keyTimer !== null) clearTimeout(this.#keyTimer);
    this.#keyTimer = null;
    if (this.#tailTimer !== null) clearTimeout(this.#tailTimer);
    this.#tailTimer = null;
    this.#releaseCapture();
    this.#imageCapture = null;
    this.#stream = null;
    if (this.#video) {
      this.#video.pause();
      this.#video.srcObject = null;
      this.#video.remove();
    }
    this.#video = null;
  }

  #resetTuning(): void {
    this.#tuned = { quality: QUALITY_PRESETS[this.#settings.value.quality].quality, scale: 1 };
    this.#stallReported = false;
  }

  get #maxVideoChars(): number {
    return this.#deps.maxVideoChars ?? VIDEO_MAX_CHARS;
  }

  #hasAudience(): boolean {
    return this.#call.participants.some((p) => !p.self) && this.#audience().wanted;
  }

  /** The video to send, if this sender can make it */
  #target(): VideoTarget | null {
    if (this.#mode === 'web' && !this.#deps.encodeEnv) return null;
    return this.#deps.video?.() ?? null;
  }

  #emitVideo(b64: string, key: boolean, codec: VideoCodec, matrix: VideoMatrix | undefined): void {
    const q = lastVideoSeq + 1;
    // Every chunk goes out: a dropped one would break the frames after it (the ticks wait for the backlog instead)
    for (const chunk of splitVideo({ f: nextFrameId(), q, key, codec, matrix }, b64)) this.#call.emit(SCREEN_VIDEO, chunk);
    lastVideoSeq = q;
    this.#sentSeq = q;
    this.#oversized = 0;
    if (key) this.#broken = false;
    if (this.#tailTimer !== null) clearTimeout(this.#tailTimer);
    this.#tailTimer = setTimeout(() => { this.#tailTimer = null; this.#deps.onVideoQuiet?.(); }, TAIL_ANNOUNCE_MS);
  }

  /**
   * A frame that would not get through to the viewers is not sent (some of its chunks would be dropped on the way).
   * Returns false when the share falls back to images
   */
  #dropTooLarge(): boolean {
    this.#broken = true;
    if (++this.#oversized < OVERSIZE_GIVE_UP) return true;
    this.#deps.onVideoFail?.('frame_too_large');
    return false;
  }

  #askCaptureForKey(): void {
    if (this.#starting || this.#keyTimer !== null) return;
    const wait = this.#lastKeyAt + KEY_COOLDOWN_MS - this.#now();
    if (wait > 0) {
      this.#keyTimer = setTimeout(() => {
        this.#keyTimer = null;
        this.#askCaptureForKey();
      }, wait);
      return;
    }
    this.#lastKeyAt = this.#now();
    this.#deps.keyframe?.();
  }

  #holdCapture(): void {
    if (this.#holdTimer !== null) return;
    this.#deps.hold?.(true);
    const wait = () => {
      if (this.#active && (this.#call.bufferedAmount ?? 0) > BACKLOG_LIMIT) this.#holdTimer = setTimeout(wait, BACKLOG_RETRY_MS);
      else this.#releaseCapture();
    };
    this.#holdTimer = setTimeout(wait, BACKLOG_RETRY_MS);
  }

  #releaseCapture(): void {
    if (this.#holdTimer === null) return;
    clearTimeout(this.#holdTimer);
    this.#holdTimer = null;
    this.#deps.hold?.(false);
  }

  #inFlight(): boolean {
    return this.#ticking && this.#tickEpoch === this.#epoch;
  }

  #scheduleTick(delay: number): void {
    if (!this.#active || this.#mode !== 'web') return;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#frameTick(), Math.max(0, delay));
  }

  /** 1 フレームぶんの処理。次の呼び出しを自分で予約する */
  async #frameTick(): Promise<void> {
    this.#timer = null;
    if (!this.#active || this.#inFlight()) return;
    const epoch = this.#epoch;
    const t0 = this.#now();
    let delay: number;
    this.#ticking = true;
    this.#tickEpoch = epoch;
    try {
      if (!this.#call.joined) {
        this.stop();
        this.#onStall('left_call');
        return;
      }
      this.#outgoing?.check();
      if (!this.#call.listed || !this.#hasAudience()) {
        this.#idle = true;
        delay = IDLE_MS;
      } else if ((this.#call.bufferedAmount ?? 0) > BACKLOG_LIMIT) delay = BACKLOG_RETRY_MS;
      else {
        if (this.#idle) this.#resume();
        delay = await this.#captureAndSend(epoch);
      }
    } catch {
      if (epoch !== this.#epoch) return;
      this.stop();
      this.#onStall('send_failed');
      return;
    } finally {
      if (this.#tickEpoch === epoch) this.#ticking = false;
    }
    if (epoch !== this.#epoch || !this.#active) return;
    if (this.#timer === null) this.#timer = setTimeout(() => void this.#frameTick(), Math.max(0, delay - (this.#now() - t0)));
  }

  /** 止めていた送りを再開する。次の 1 枚は、変わっていなくても送る。取り込みの失敗は、ここから数える */
  #resume(): void {
    this.#idle = false;
    this.#wantKey = true;
    this.#lastDiff = null;
    this.#startedAt = this.#now();
    this.#lastGrabAt = 0;
  }

  /** 画面を 1 枚取り込む。<video> に描けなければ ImageCapture（あれば）を使う。まだ映像が無ければ null */
  async #grab(): Promise<Grabbed | null> {
    if (this.#imageCapture) {
      const bmp = await this.#imageCapture.grabFrame();
      return { source: bmp, w: bmp.width, h: bmp.height, close: () => bmp.close() };
    }
    const video = this.#video;
    if (!video || !video.videoWidth || !video.videoHeight) return null;
    return { source: video, w: video.videoWidth, h: video.videoHeight };
  }

  async #captureAndSend(epoch: number): Promise<number> {
    const g = await this.#grab();
    if (epoch !== this.#epoch) {
      g?.close?.();
      return VIDEO_WAIT_MS;
    }
    if (!g) {
      this.#noteStall('映像が始まりません');
      return VIDEO_WAIT_MS;
    }
    try {
      return this.#encodeAndSend(g);
    } finally {
      g.close?.();
    }
  }

  /** 取り込めない状態が続いたら、ImageCapture に替える。それでもだめなら一度のみ通知する（トラックの名前やログは出さない） */
  #noteStall(why: string): void {
    const now = this.#now();
    if (now - (this.#lastGrabAt || this.#startedAt) < VIDEO_STALL_MS) return;
    const track = this.#stream?.getVideoTracks()[0];
    const Ctor = (globalThis as { ImageCapture?: new (t: MediaStreamTrack) => ImageCaptureLike }).ImageCapture;
    if (!this.#imageCapture && track && typeof Ctor === 'function') {
      try {
        this.#imageCapture = new Ctor(track);
        this.#lastGrabAt = now;
        return;
      } catch {
        // ImageCapture を使えない環境
      }
    }
    if (this.#stallReported) return;
    this.#stallReported = true;
    this.#onStall(`video_stalled:${why}`);
  }

  #canvasFor(which: 'send' | 'diff'): HTMLCanvasElement {
    if (which === 'send') return this.#canvas ?? (this.#canvas = document.createElement('canvas'));
    return this.#diffCanvas ?? (this.#diffCanvas = document.createElement('canvas'));
  }

  /** 縮小して変化を見て、変わったときだけ符号化して送る */
  #encodeAndSend(g: Grabbed): number {
    const settings = this.#settings.value;
    const preset = QUALITY_PRESETS[settings.quality];
    const minInterval = 1000 / settings.fps;

    const dc = this.#canvasFor('diff');
    dc.width = DIFF_W;
    dc.height = DIFF_H;
    const dctx = dc.getContext('2d', { willReadFrequently: true });
    if (!dctx) throw new AppError('canvas を使用できません');
    dctx.drawImage(g.source, 0, 0, DIFF_W, DIFF_H);
    const data = dctx.getImageData(0, 0, DIFF_W, DIFF_H).data;
    if (isBlankFrame(data)) {
      this.#noteStall('映像が空です');
      return VIDEO_WAIT_MS;
    }
    const now = this.#now();
    this.#lastGrabAt = now;
    const target = this.#target();
    if ((target?.codec ?? null) !== this.#codec) this.#switchTo(target?.codec ?? null);
    const key = this.#call.participants.map((p) => p.peer).join(',');
    const force = key !== this.#audienceKey;
    const diff = frameDiff(this.#lastDiff, data);
    const peak = framePeakDiff(this.#lastDiff, data);
    if (target) {
      this.#audienceKey = key;
      this.#encodeVideo(g, target, data, this.#lastDiff === null || isChanged(diff, peak));
      return minInterval;
    }
    const send = shouldSend({
      diff,
      peak,
      sinceSentMs: now - this.#lastSentAt,
      force,
      keepaliveMs: resendAfter(this.#audience().supported, this.#settling),
    });
    if (!send) return minInterval;
    this.#settling = force || isChanged(diff, peak);
    this.#lastDiff = data;
    this.#audienceKey = key;

    const size = fitSize(g.w, g.h, preset.maxEdge, this.#tuned.scale);
    const out = encodeFrame(this.#canvasFor('send'), g.source, size.w, size.h, { quality: this.#tuned.quality });
    if (!out.b64) throw new AppError('画像にできません');

    const chunks = this.#emitFrame(out.b64);
    this.#lastSentAt = now;
    this.#tuned = tuneQuality(this.#tuned, out.b64.length, preset);
    return nextInterval({ fps: settings.fps, weight: frameWeight(out.b64.length, chunks), budgetKBps: SERVER_BUDGET_KBPS });
  }

  /** Images and video, or one codec and another: the next picture goes out in full */
  #switchTo(codec: VideoCodec | null): void {
    this.#codec = codec;
    this.#lastDiff = null;
    this.#audienceKey = '';
    this.#wantKey = codec !== null;
    this.#lastKeyAt = -Infinity;
    this.#videoSize = '';
    this.#oversized = 0;
    this.#broken = false;
    this.#settle = 0;
    this.#sentSeq = null;
    if (codec) return;
    this.#outgoing?.close();
    this.#outgoing = null;
  }

  /** Puts the picture into the encoder, if it changed, a viewer needs a key frame or it is still being sharpened */
  #encodeVideo(g: Grabbed, target: VideoTarget, thumb: Uint8ClampedArray, changed: boolean): void {
    const now = this.#now();
    const key = this.#broken || (this.#wantKey && now - this.#lastKeyAt >= KEY_COOLDOWN_MS);
    if (!changed && !key && this.#settle === 0) return;
    const outgoing = (this.#outgoing ??= new VideoOutgoing({
      env: this.#deps.encodeEnv!,
      perFrameBitrate: this.#deps.perFrameBitrate,
      now: this.#now,
      onPacket: (data, isKey, codec, matrix) => this.#sendPacket(data, isKey, codec, matrix),
      onFail: (reason) => this.#deps.onVideoFail?.(reason),
    }));
    // Behind: skip this picture (a later one is compared with the last one encoded)
    if (outgoing.busy) return;
    const settings = this.#settings.value;
    if (this.#videoScale < 1 && now - this.#shrunkAt >= FULL_SIZE_RETRY_MS) this.#videoScale = 1;
    const edge = Math.min(QUALITY_PRESETS[settings.quality].maxEdge, Math.max(g.w, g.h));
    const size = evenSize(fitSize(g.w, g.h, edge, this.#videoScale));
    // Every new size starts with a key frame, so a window being resized gives at most one a second
    const resized = `${size.w}x${size.h}` !== this.#videoSize;
    if (resized && now - this.#lastKeyAt < KEY_COOLDOWN_MS) return;
    const canvas = this.#canvasFor('send');
    canvas.width = size.w;
    canvas.height = size.h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new AppError('canvas を使えません');
    ctx.drawImage(g.source, 0, 0, size.w, size.h);
    const config = encoderSettings(target.codec, size.w, size.h, target.bitrate, settings.fps, this.#deps.kind ?? 'screen');
    if (!outgoing.encode(canvas, target.codec, config, key)) return;
    this.#settle = changed ? SETTLE_FRAMES : Math.max(0, this.#settle - 1);
    this.#lastDiff = thumb;
    this.#videoSize = `${size.w}x${size.h}`;
    if (!key && !resized) return;
    this.#wantKey = false;
    this.#lastKeyAt = now;
  }

  #sendPacket(data: Uint8Array, key: boolean, codec: VideoCodec, matrix: VideoMatrix | undefined): void {
    if (!this.#active || this.#codec !== codec) return;
    if (!this.#call.joined || !this.#call.listed || !this.#hasAudience() || (this.#broken && !key)) {
      this.#broken = true;
      return;
    }
    const b64 = toBase64(data);
    if (b64.length > this.#maxVideoChars) {
      if (!this.#dropTooLarge()) return;
      // The next key frame is encoded small enough to fit, with some margin
      this.#videoScale = Math.max(LEAST_VIDEO_SIZE, this.#videoScale * Math.sqrt(this.#maxVideoChars / b64.length) * 0.9);
      this.#shrunkAt = this.#now();
      return;
    }
    try {
      this.#emitVideo(b64, key, codec, matrix);
    } catch {
      this.stop();
      this.#onStall('send_failed');
    }
  }

  /**
   * 符号化したフレームを分割して送る。送った分割数を返す。途中で打ち切った画像は、短い間隔で再送する（続けて 3 回まで）。
   * 通話の送信（1 本の WebSocket の順に出る）は音声と共有なので、映像のかけらは、送信待ちが上限を超えたら残りを捨てる。
   * 音声（別の送信側）は、ここでは止めない。捨てたフレームは受信側で組み立てられず、次のフレームで取り直す。
   */
  #emitFrame(b64: string): number {
    const chunks = splitFrame(nextFrameId(), b64);
    let sent = 0;
    for (const c of chunks) {
      if ((this.#call.bufferedAmount ?? 0) > BACKLOG_LIMIT) break;
      this.#call.emit(EVENT_FRAME, c);
      sent += 1;
    }
    this.#cuts = sent < chunks.length ? this.#cuts + 1 : 0;
    if (this.#cuts > 0 && this.#cuts <= MAX_CUT_RESENDS) this.#settling = true;
    return sent;
  }

  #queueNative(frame: ScreenFrame, changed: boolean): void {
    this.#pendingNative = frame;
    this.#pendingChanged = changed;
    // 予約が遅れているときは、取り消していま送り直す
    if (this.#nativeTimer !== null && this.#nativeNextAt <= this.#now()) {
      clearTimeout(this.#nativeTimer);
      this.#nativeTimer = null;
    }
    this.#flushNative();
  }

  /** ネイティブの取得は同じ画面を作り直さないので、再送は最後の 1 枚で行う */
  #scheduleResend(): void {
    if (this.#resendTimer !== null) clearTimeout(this.#resendTimer);
    this.#resendTimer = setTimeout(() => {
      this.#resendTimer = null;
      if (this.#lastNative && !this.#pendingNative) this.#queueNative(this.#lastNative, false);
    }, resendAfter(this.#audience().supported, this.#settling));
  }

  #flushNative(): void {
    if (!this.#active || this.#mode !== 'native' || this.#nativeTimer !== null || !this.#pendingNative) return;
    if (this.#target()) {
      this.#pendingNative = null;
      return;
    }
    let wait = this.#nativeNextAt - this.#now();
    if (!this.#call.listed) wait = Math.max(wait, IDLE_MS);
    if (wait <= 0 && (this.#call.bufferedAmount ?? 0) > BACKLOG_LIMIT) wait = BACKLOG_RETRY_MS;
    if (wait > 0) {
      this.#nativeTimer = setTimeout(() => {
        this.#nativeTimer = null;
        this.#flushNative();
      }, wait);
      return;
    }
    const f = this.#pendingNative;
    this.#pendingNative = null;
    if (!this.#call.joined) {
      this.stop();
      this.#onStall('left_call');
      return;
    }
    if (!this.#hasAudience()) return;
    try {
      this.#settling = this.#pendingChanged;
      const chunks = this.#emitFrame(f.data);
      this.#lastSentAt = this.#now();
      this.#audienceKey = this.#call.participants.map((p) => p.peer).join(',');
      const preset = QUALITY_PRESETS[this.#settings.value.quality];
      this.#nativeNextAt = this.#now() + nextInterval({
        fps: this.#settings.value.fps,
        weight: frameWeight(f.data.length, chunks),
        budgetKBps: SERVER_BUDGET_KBPS,
      });
      const next = tuneQuality(this.#tuned, f.data.length, preset);
      const changed = next.quality !== this.#tuned.quality || next.scale !== this.#tuned.scale;
      this.#tuned = next;
      if (changed) this.#onTune?.(next);
      this.#scheduleResend();
    } catch {
      this.stop();
      this.#onStall('send_failed');
    }
  }
}
