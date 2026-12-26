/** 本体の送信側・設定・プレビューで共有する、画像の選択肢。 */
/** quality is of images (JPEG), bitrate (bits per second, the upper target) of video */
/**
 * `bitrate` is for the encoder of the Linux capture (GStreamer). `webBitrate` is for WebCodecs (Windows, and the
 * camera), which needs less for the same quality at 720p (GStreamer at 1.2 Mbps looks worse than the images)
 */
export type QualityPreset = { readonly label: string; readonly maxEdge: number; readonly quality: number; readonly bitrate: number; readonly webBitrate: number };
export const QUALITY_PRESETS: Readonly<Record<'p480' | 'p720' | 'p1080', QualityPreset>> = Object.freeze({
  p480: Object.freeze({ label: '480p・品質 50%', maxEdge: 854, quality: 0.5, bitrate: 800_000, webBitrate: 800_000 }),
  p720: Object.freeze({ label: '720p・品質 60%', maxEdge: 1280, quality: 0.6, bitrate: 1_500_000, webBitrate: 1_200_000 }),
  p1080: Object.freeze({ label: '1080p・品質 80%', maxEdge: 1920, quality: 0.8, bitrate: 3_000_000, webBitrate: 3_000_000 }),
});
export const FPS_OPTIONS: readonly number[] = Object.freeze([5, 20]);
/** サーバーの流量制限のうち映像が使う予算（1 回の重さ + payload の KB）。 */
export const SERVER_BUDGET_KBPS = 2400;
