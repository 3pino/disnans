// デバイスの違い（Android の WebView・WebView2・WebKitGTK）は getUserMedia の許可の表示だけなので、ここでは分けない。

import { AppError } from './errors';

export function photoFileName(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `写真-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.jpg`;
}

/** 映像の大きさがまだ無いときは例外 */
export async function captureJpeg(video: HTMLVideoElement): Promise<Blob> {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (w <= 0 || h <= 0) throw new AppError('映像がまだありません');
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new AppError('画像を描けませんでした');
  ctx.drawImage(video, 0, 0, w, h);
  return await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new AppError('写真を作成できませんでした'))), 'image/jpeg', 0.9),
  );
}

export function cameraErrorText(e: unknown): string {
  const name = e instanceof Error ? e.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'カメラの使用が許可されていません';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'カメラが見つかりません';
  return 'カメラを起動できませんでした';
}
