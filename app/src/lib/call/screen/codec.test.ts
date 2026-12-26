// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  FPS_OPTIONS,
  QUALITY_PRESETS,
  SERVER_BUDGET_KBPS,
  encodeFrame,
  estimateBandwidth,
  fitSize,
  formatBytes,
  sniffImageMime,
  type EncodeCanvas,
  type EncodeContext,
} from './codec';

// ---- 形式の見分け・縮小（純粋） ----

describe('sniffImageMime', () => {
  it('JPEG・PNG・WebP を、先頭の base64 から見分ける。それ以外は null', () => {
    expect(sniffImageMime('/9j/4AAQ')).toBe('image/jpeg');
    expect(sniffImageMime('iVBORw0KGgoAAA')).toBe('image/png');
    expect(sniffImageMime('UklGRAAAAAAARUJQVlA4')).toBe('image/webp');
    expect(sniffImageMime('PHN2Zz48L3N2Zz4=')).toBeNull();
    // RIFF だが WEBP でないもの（WAV など）は webp にしない
    expect(sniffImageMime('UklGRAAAAAAAWAVEfmt')).toBeNull();
  });
});

describe('fitSize', () => {
  it('長辺を maxEdge に収める。拡大はしない（小さい画面は、そのまま）', () => {
    expect(fitSize(1920, 1080, 1280)).toEqual({ w: 1280, h: 720 });
    expect(fitSize(800, 600, 1280)).toEqual({ w: 800, h: 600 });
  });

  it('scale は画質調整の倍率。0 より小さくならない（最小は 1px）', () => {
    expect(fitSize(1000, 500, 1000, 0.5)).toEqual({ w: 500, h: 250 });
    expect(fitSize(1, 1, 1)).toEqual({ w: 1, h: 1 });
    expect(fitSize(100000, 1, 10)).toEqual({ w: 10, h: 1 });
  });
});

describe('estimateBandwidth / formatBytes', () => {
  it('画像のバイト数は base64 の 3/4。毎秒の流れは fps 倍（予算を超えたら上限で止まる）', () => {
    expect(estimateBandwidth(1000, 5)).toEqual({ imageBytes: 750, bytesPerSec: 5000, capped: false });
    const big = estimateBandwidth(1_000_000, 20);
    expect(big.capped).toBe(true);
    expect(big.bytesPerSec).toBe(SERVER_BUDGET_KBPS * 1024);
  });

  it('バイト数は KB / MB。0 でも 1 KB と出す', () => {
    expect(formatBytes(0)).toBe('1 KB');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
  });
});

describe('定数（凍っている・旧い版と同じ値）', () => {
  it('画質・FPS は、固定の値', () => {
    expect(Object.isFrozen(QUALITY_PRESETS)).toBe(true);
    expect(QUALITY_PRESETS.p720.quality).toBe(0.6);
    expect(QUALITY_PRESETS.p720.bitrate).toBe(1_500_000);
    expect(QUALITY_PRESETS.p1080.maxEdge).toBe(1920);
    expect(FPS_OPTIONS).toEqual([5, 20]);
  });
});

// ---- encodeFrame（偽の canvas で） ----

/** 偽の canvas。toDataURL は形式ごとの「画像」を返す（先頭の署名と長さを決められる） */
function fakeCanvas(opts: { images: Record<string, string>; ctxNull?: boolean }) {
  const calls: { type: string; quality?: number }[] = [];
  const ctx: EncodeContext = { drawImage: () => {} };
  const cv: EncodeCanvas = {
    width: 0,
    height: 0,
    getContext: () => (opts.ctxNull ? null : ctx),
    toDataURL: (type, quality) => {
      calls.push({ type, quality });
      return `data:${type};base64,${opts.images[type] ?? '/9j/'}`;
    },
  };
  return { cv, calls };
}

const JPEG = '/9j/' + 'A'.repeat(100);
const PNG = 'iVBORw0KGgo' + 'A'.repeat(300);

describe('encodeFrame', () => {
  it('JPEG にする', () => {
    const { cv, calls } = fakeCanvas({ images: { 'image/jpeg': JPEG } });
    const out = encodeFrame(cv, {}, 640, 360, { quality: 0.6 });
    expect(out).toEqual({ mime: 'image/jpeg', b64: JPEG });
    expect(calls).toEqual([{ type: 'image/jpeg', quality: 0.6 }]);
    expect(cv.width).toBe(640);
    expect(cv.height).toBe(360);
  });

  it('作れない形式は別の形式で返ってくるので、実際の形式を返す', () => {
    const { cv } = fakeCanvas({ images: { 'image/jpeg': PNG } });
    expect(encodeFrame(cv, {}, 10, 10, { quality: 0.5 })).toEqual({ mime: 'image/png', b64: PNG });
  });

  it('canvas の文脈が取れなければ、例外（送らない）', () => {
    const { cv } = fakeCanvas({ images: {}, ctxNull: true });
    expect(() => encodeFrame(cv, {}, 1, 1, { quality: 0.5 })).toThrow('canvas を使用できません');
  });
});
