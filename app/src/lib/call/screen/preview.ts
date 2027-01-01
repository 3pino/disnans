/** 設定の「プレビュー」: 撮った 1 枚を今の設定で符号化し、大きさと帯域を見積もる。画面は撮らない */
import { AppError } from '../../errors';
import { encodeFrame, estimateBandwidth, fitSize, QUALITY_PRESETS, type EncodeCanvas } from './codec';
import type { ScreenSettingsValue } from './types';

export type PreviewResult = {
  /** data: の URL（img の src に入れられる） */
  src: string;
  mime: string;
  width: number;
  height: number;
  imageBytes: number;
  /** 動き続けたときの帯域（バイト / 秒）。サーバーの予算で頭打ち */
  bytesPerSec: number;
  capped: boolean;
};

export function encodePreview(source: unknown, srcSize: { width: number; height: number }, value: ScreenSettingsValue, makeCanvas: () => EncodeCanvas): PreviewResult {
  const preset = QUALITY_PRESETS[value.quality] ?? QUALITY_PRESETS.p720!;
  const size = fitSize(srcSize.width, srcSize.height, preset.maxEdge);
  const out = encodeFrame(makeCanvas(), source, size.w, size.h, { quality: preset.quality });
  const band = estimateBandwidth(out.b64.length, value.fps);
  return {
    src: `data:${out.mime};base64,${out.b64}`,
    mime: out.mime,
    width: size.w,
    height: size.h,
    imageBytes: band.imageBytes,
    bytesPerSec: band.bytesPerSec,
    capped: band.capped,
  };
}

/** DOM に触れるのは、呼んだときだけ */
export function loadSnapshotCanvas(dataUrl: string): Promise<{ canvas: HTMLCanvasElement; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth;
      const height = img.naturalHeight;
      if (width <= 0 || height <= 0) {
        reject(new AppError('画像の大きさを取得できません'));
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new AppError('canvas を使用できません'));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      resolve({ canvas, width, height });
    };
    img.onerror = () => reject(new AppError('画像を読み込めませんでした'));
    img.src = dataUrl;
  });
}

export function newCanvas(): EncodeCanvas {
  return document.createElement('canvas') as unknown as EncodeCanvas;
}
