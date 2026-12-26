/**
 * 画面の 1 枚を、送れる画像にする純粋な部品。
 * DOM は作らない（canvas は引数で受ける。読み込むときに DOM を触らない）。
 * 送信側（sender）と、設定の見本（settings の preview）が使う。
 */

import { AppError } from '../../errors';
import { SERVER_BUDGET_KBPS } from './constants';
import { sniffImageMime } from './protocol';
export { QUALITY_PRESETS, FPS_OPTIONS, SERVER_BUDGET_KBPS, type QualityPreset } from './constants';
export { sniffImageMime } from './protocol';

/** 符号化の結果（mime は実際の形式。b64 は base64 の本体） */
export type EncodedFrame = { mime: string; b64: string };

/** 符号化に要る canvas の口（DOM の HTMLCanvasElement の必要な部分だけ） */
export type EncodeCanvas = {
  width: number;
  height: number;
  getContext(kind: '2d'): EncodeContext | null;
  toDataURL(type: string, quality?: number): string;
};
export type EncodeContext = {
  drawImage(source: unknown, dx: number, dy: number, dw: number, dh: number): void;
};

/** 長辺が maxEdge に収まるように縮小した大きさ。拡大はしない。scale は画質調整の倍率 */
export function fitSize(w: number, h: number, maxEdge: number, scale = 1): { w: number; h: number } {
  const r = Math.min(1, (maxEdge * scale) / Math.max(w, h, 1));
  return { w: Math.max(1, Math.round(w * r)), h: Math.max(1, Math.round(h * r)) };
}


/** 1 フレームのサイズと、動き続けたときの帯域の見積もり（サーバーの予算を超える分は間隔が空く） */
export function estimateBandwidth(b64Length: number, fps: number, budgetKBps = SERVER_BUDGET_KBPS): { imageBytes: number; bytesPerSec: number; capped: boolean } {
  const imageBytes = Math.floor((b64Length * 3) / 4);
  const raw = b64Length * fps;
  const cap = budgetKBps * 1024;
  return { imageBytes, bytesPerSec: Math.min(raw, cap), capped: raw > cap };
}

/** バイト数を読みやすくする（KB / MB） */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * source を w×h に縮小して canvas に描き、JPEG にする。
 * 作れない形式は PNG などに替わって返ってくるので、実際の形式で数える。
 */
export function encodeFrame(cv: EncodeCanvas, source: unknown, w: number, h: number, o: { quality: number }): EncodedFrame {
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d');
  if (!ctx) throw new AppError('canvas を使用できません');
  ctx.drawImage(source, 0, 0, w, h);
  const url = cv.toDataURL('image/jpeg', o.quality);
  const b64 = url.slice(url.indexOf(',') + 1);
  return { mime: sniffImageMime(b64) ?? 'image/jpeg', b64 };
}
