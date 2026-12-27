import { QUALITY_PRESETS } from './codec';
import { DIFF_THRESHOLD } from './diff';
import { KEEPALIVE_FRAME_MS } from './pacing';
import { SCREEN_FRAME, SCREEN_QUERY, SCREEN_STATE } from './receiver.svelte';
import type { ScreenCapturePort, ScreenFrame, ScreenSettingsValue, ScreenSource, ScreenVideoFrame } from './types';
import type { VideoCodec } from './video';
import { captureFailure, isCaptureCancelled, pickVideo, stopTracks, type CameraFacing } from './webCapture';

/**
 * 共有する映像の取得元（ポート）。OS ごとの違い（getDisplayMedia / Android のネイティブ中継 / Linux の取得）は
 * ここのアダプタが持ち、共有の store は取得元がどれかを知らない。選ぶのは store を作るときの 1 回だけ（selectScreenSource）。
 */
export type ScreenHooks = {
  /** 取得したフレーム（ネイティブの取得だけ。web は stream を返す） */
  onFrame(frame: ScreenFrame): void;
  /** An encoded video frame (a source that encodes) */
  onVideo?(frame: ScreenVideoFrame): void;
  /** The source cannot encode video */
  onVideoFailed?(): void;
  /** OS 側（通知欄の停止など）で終わった */
  onEnd(): void;
};

export type ScreenAcquired = {
  /** web の取得。ネイティブはフレームを onFrame に流すので null */
  stream: MediaStream | null;
  /** 取得したものを（共有を始めずに）捨てる。ネイティブは何もしない（遅い完了は橋が取得番号で破棄する） */
  discard(): void;
};

export type ScreenFailure = { silent: boolean; message: string };

/** The video the viewers can take */
export type VideoTarget = { codec: VideoCodec; bitrate: number };

/** 自分のプレビューを表示しているかと、送る相手がいるか。video: send video instead of images */
export type ScreenDemand = { preview: boolean; send: boolean; video?: VideoTarget | null };

export interface ScreenSourcePort {
  /** 取得したフレームを通話へ送るのが、取得側（ネイティブ）か。true なら JS の送信側・状態・問い合わせを持たない */
  readonly relay: boolean;
  canStart(source: ScreenSource): boolean;
  start(source: ScreenSource, settings: ScreenSettingsValue, hooks: ScreenHooks): Promise<ScreenAcquired>;
  /** 取得中の品質調整（できない取得元では何もしない） */
  tune(patch: { quality?: number; scale?: number }): void;
  /** 画像にする処理の要否を伝える。取得側が画像を送ってこない間は true（しることが無ければ false） */
  demand(state: ScreenDemand): boolean;
  /** The source encodes video itself (Linux screen), instead of the sender */
  readonly encodes?: boolean;
  /** Asks a source that encodes for a key frame */
  keyframe?(): void;
  /** Tells a source that encodes to wait while the call cannot take more */
  hold?(on: boolean): void;
  /** 取得の停止。許可待ちの途中でも届く。web は何もしない */
  stop(): Promise<void>;
  /** 失敗を、利用者に見せる形にする（キャンセルは silent） */
  failure(source: ScreenSource, error: unknown): ScreenFailure;
}

function failure(source: ScreenSource, error: unknown): ScreenFailure {
  return { silent: source === 'screen' && isCaptureCancelled(error), message: captureFailure(source, error) };
}

/** ブラウザ・Windows: getDisplayMedia / getUserMedia（カメラはどの環境でもここ） */
export class WebScreenSource implements ScreenSourcePort {
  readonly relay = false;
  canStart(source: ScreenSource): boolean {
    const media = globalThis.navigator?.mediaDevices;
    return source === 'camera' ? typeof media?.getUserMedia === 'function' : typeof media?.getDisplayMedia === 'function';
  }
  /** カメラの向き（共有を始めるときに望む向き） */
  facing: CameraFacing = 'environment';
  async start(source: ScreenSource, settings: ScreenSettingsValue, _hooks?: ScreenHooks): Promise<ScreenAcquired> {
    const stream = await pickVideo(source, settings.fps, this.facing);
    return { stream, discard: () => stopTracks(stream) };
  }
  tune(_patch: { quality?: number; scale?: number }): void {}
  demand(_state: ScreenDemand): boolean { return false; } // プレビューは <video>。画像にするのは送信側だけ
  async stop(): Promise<void> {}
  failure = failure;
}

/** 開いてある映像（カメラのプレビューで開いたもの）を、そのまま共有に使う取得元 */
export class PresetStreamSource implements ScreenSourcePort {
  readonly relay = false;
  constructor(private readonly stream: MediaStream) {}
  canStart(): boolean { return true; }
  async start(): Promise<ScreenAcquired> {
    return { stream: this.stream, discard: () => stopTracks(this.stream) };
  }
  tune(_patch: { quality?: number; scale?: number }): void {}
  demand(_state: ScreenDemand): boolean { return false; }
  async stop(): Promise<void> {}
  failure = failure;
}

/** ネイティブの取得（OS の画面を橋から受ける）。送るのは JS の送信側か、ネイティブか（サブクラス） */
abstract class NativeScreenSource implements ScreenSourcePort {
  abstract readonly relay: boolean;
  /** 取得側に伝えた値（開始の直後は、取得側の既定） */
  protected sent = true;
  constructor(protected readonly capture: ScreenCapturePort) {}
  canStart(source: ScreenSource): boolean { return source === 'screen'; }
  async start(_source: ScreenSource, settings: ScreenSettingsValue, hooks: ScreenHooks): Promise<ScreenAcquired> {
    this.sent = true;
    const preset = QUALITY_PRESETS[settings.quality];
    await this.capture.start({
      maxEdge: preset.maxEdge, quality: preset.quality, fps: settings.fps,
      format: 'jpeg', diffThreshold: DIFF_THRESHOLD, keepaliveMs: KEEPALIVE_FRAME_MS,
      ...(this.relay ? { callRelay: { frameEvent: SCREEN_FRAME, stateEvent: SCREEN_STATE, queryEvent: SCREEN_QUERY, state: { source: 'screen' } }, bitrate: preset.bitrate } : {}),
      onEnd: hooks.onEnd,
      ...(hooks.onVideo ? { onVideo: hooks.onVideo, onVideoFailed: hooks.onVideoFailed } : {}),
    }, hooks.onFrame);
    return { stream: null, discard: () => {} };
  }
  tune(patch: { quality?: number; scale?: number }): void { void this.capture.update(patch).catch(() => {}); }
  abstract demand(state: ScreenDemand): boolean;
  /** 変わったときだけ取得側へ伝える。失敗したら、次にもう一度伝える */
  protected tell(value: boolean, patch: { paused?: boolean; preview?: boolean }): void {
    if (value === this.sent) return;
    this.sent = value;
    void this.capture.update(patch).catch(() => { this.sent = !value; });
  }
  stop(): Promise<void> { return this.capture.stop(); }
  failure = failure;
}

/** Linux: 橋からフレームを受け、JS の送信側が通話へ送る。動画は取得側（screen_video.rs）が符号化する */
export class NativeFramesScreenSource extends NativeScreenSource {
  readonly relay = false;
  readonly encodes = true;
  /** What the capture was last told (it starts making images) */
  private told = { paused: false, images: true, videoCodec: 'none' as VideoCodec | 'none', bitrate: 0 };
  private held = false;

  override async start(source: ScreenSource, settings: ScreenSettingsValue, hooks: ScreenHooks): Promise<ScreenAcquired> {
    this.told = { paused: false, images: true, videoCodec: 'none', bitrate: 0 };
    this.held = false;
    return super.start(source, settings, hooks);
  }

  /** プレビューも送る相手も無い間は、取得側を止める。動画で送る間の画像は、自分のプレビューにだけ作る */
  demand({ preview, send, video }: ScreenDemand): boolean {
    const encode = send && video ? video : null;
    const next = {
      paused: !(preview || send),
      images: preview || !video,
      videoCodec: encode?.codec ?? 'none' as const,
      bitrate: encode?.bitrate ?? 0,
    };
    const before = this.told;
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== before[k]);
    if (changed.length > 0) {
      this.told = next;
      const patch = Object.fromEntries(changed.filter((k) => k !== 'bitrate' || encode).map((k) => [k, next[k]]));
      void this.capture.update(patch).catch(() => { if (this.told === next) this.told = before; });
    }
    return next.paused || !next.images;
  }

  keyframe(): void { void this.capture.update({ keyframe: true }).catch(() => {}); }

  hold(on: boolean): void {
    if (on === this.held) return;
    this.held = on;
    void this.capture.update({ hold: on }).catch(() => { this.held = !on; });
  }
}

/** Android: 取得から通話への送信までネイティブが持つ（前景・背景とも）。JS はプレビューだけ */
export class NativeRelayScreenSource extends NativeScreenSource {
  readonly relay = true;
  override tune(_patch: { quality?: number; scale?: number }): void {} // 調整もネイティブが持つ
  /** 送る相手の判断はネイティブ。JS はプレビューを表示しているかだけを伝える（sent は「表示している」） */
  demand({ preview }: ScreenDemand): boolean {
    this.tell(preview, { preview });
    return false;
  }
}

/** 取得元を選ぶ（store を作るときの 1 回）。ネイティブの取得が無ければ web */
export function selectScreenSource(capture: ScreenCapturePort): ScreenSourcePort {
  if (!capture.supported) return new WebScreenSource();
  return capture.supportsCallRelay === true ? new NativeRelayScreenSource(capture) : new NativeFramesScreenSource(capture);
}
