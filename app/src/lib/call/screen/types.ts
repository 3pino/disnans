/** 本体の通話と画面共有が使う型。プラグインの実行環境には依存しない。 */
import type { VideoCodec, VideoMatrix } from './video';
import type { DecodeEnv } from './videoDecode';
import type { EncodeEnv } from './videoEncode';
import type { VideoSurface } from './videoSurface';

export type ScreenSource = 'screen' | 'camera';
export type ScreenSettingsValue = { fps: 5 | 20; quality: 'p480' | 'p720' | 'p1080' };
export type ScreenSettingsPort = {
  readonly value: ScreenSettingsValue;
  patch(patch: Partial<ScreenSettingsValue>): void;
  subscribe(fn: () => void): () => void;
};
export type ScreenFrame = { data: string; mime: string; width: number; height: number };
/** A video frame encoded by the capture (`data` is base64) */
export type ScreenVideoFrame = { data: string; key: boolean; codec: VideoCodec; matrix?: VideoMatrix };
export type ScreenSnapshot = { dataUrl: string; width: number; height: number; source: 'screen' | 'app' };
export type ScreenRelay = { frameEvent: string; stateEvent: string; queryEvent?: string; state?: Record<string, string | number | boolean> };
export type ScreenCaptureOptions = {
  maxEdge: number; quality: number; fps: number; format?: 'jpeg' | 'webp';
  diffThreshold?: number; keepaliveMs?: number;
  onEnd?: () => void; callRelay?: ScreenRelay;
  /** Android with `callRelay`: the target of the video the capture encodes (bits per second) */
  bitrate?: number;
  /** Linux: the frames encoded when `update` names a `videoCodec` */
  onVideo?: (frame: ScreenVideoFrame) => void;
  onVideoFailed?: () => void;
};
export type ScreenCapturePort = {
  readonly supported: boolean;
  readonly supportsCallRelay?: boolean;
  /** 他の人の映像を表示しているかと、復号できるコーデックを伝える（Android だけ。screen.watch はネイティブが送る） */
  readonly setWatching?: (watching: boolean, codecs: readonly VideoCodec[]) => Promise<void>;
  start(opts: ScreenCaptureOptions, onFrame: (frame: ScreenFrame) => void): Promise<void>;
  /**
   * paused（Linux）: 画像にしない。preview（Android）: 自分のプレビューを表示している。
   * The rest is Linux video: images (make JPEG), videoCodec, bitrate, hold (stop encoding), keyframe (one request)
   */
  update(patch: {
    quality?: number; scale?: number; paused?: boolean; preview?: boolean;
    images?: boolean; videoCodec?: VideoCodec | 'none'; bitrate?: number; hold?: boolean; keyframe?: boolean;
  }): Promise<void>;
  stop(): Promise<void>;
  snapshot(): Promise<ScreenSnapshot>;
};
export type ScreenPipPort = {
  readonly supported: boolean; readonly active: boolean;
  enter(opts?: { aspect?: { width: number; height: number } }): Promise<boolean>;
  onChange(cb: (active: boolean) => void): () => void;
};
export type ScreenCallPort = {
  readonly joined: boolean; readonly listed: boolean; readonly myPeer: string; readonly bufferedAmount: number;
  readonly participants: readonly { peer: string; userId: string; self: boolean }[];
  emit(name: string, payload: unknown): void;
};
/** 自分の共有（このデバイス）を、全画面の表示の対象にするときの印（相手の peer とは重ならない） */
export const LOCAL_VIEW = '@local';
export type ScreenSharer = {
  peer: string; userId: string; source: ScreenSource;
  /** The latest image (null while video is shown, or before anything arrived) */
  dataUrl: string | null;
  /** The video stream, once its first frame has been drawn */
  video?: VideoSurface | null;
  lastSeen: number;
};
export type ScreenDataEvent = { peer: string; userId: string; payload: unknown };
export type ScreenShareDeps = {
  call: ScreenCallPort; capture: ScreenCapturePort; settings: ScreenSettingsPort;
  toast(text: string, kind?: 'info' | 'error'): void;
  now?: () => number;
  /** The codecs this device can decode (tests replace the probe) */
  decoders?: () => Promise<VideoCodec[]>;
  /** WebCodecs for decoding (tests replace it; null means none) */
  decodeEnv?: DecodeEnv | null;
  /** WebCodecs for encoding (null: this device sends images only) */
  encodeEnv?: EncodeEnv | null;
  /** The codecs this device can encode (tests replace the probe) */
  encoders?: (env: EncodeEnv) => Promise<VideoCodec[]>;
  /** The encoder may read the bitrate as bits per frame (WebKitGTK) */
  perFrameBitrate?: boolean;
  /** The longest video frame (base64 characters) of a web capture, where the call cannot take the usual size */
  maxVideoChars?: number;
  /** Android: the app is in its picture-in-picture window now */
  pipActive?: () => boolean;
  /** デスクトップのウィンドウが見えているかを受ける（省くと Rust から）。戻り値で外す */
  watchWindow?: (run: (shown: boolean) => void) => () => void;
};
