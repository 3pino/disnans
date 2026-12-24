/**
 * Android の画面の向き（デバイスごとの設定）。
 * auto: デバイスの設定に従う。
 * sensor: 自動回転（デバイスの自動回転の設定を無視して、センサーで回す）。
 * media: 全画面のメディア（写真・没入モードの画面共有）を見ている間だけ sensor と同じ、それ以外は縦。
 * portrait: 向きを固定（縦）。
 *
 * 保存の値 `auto` は、画面の「自動回転」ではなく「デバイスの設定に従う」。以前の「自動回転」はデバイスの設定に
 * 従う動作で、選んでいない人にも既定値として `auto` が保存されているため、値の意味（動作）を変えていない。
 * 画面の「自動回転」は `sensor`。`sensor` を知らない版は、読むと `auto` に戻す。
 */
export type OrientationMode = 'portrait' | 'media' | 'auto' | 'sensor';

export const DEFAULT_ORIENTATION: OrientationMode = 'auto';

/** ネイティブ（setScreenOrientation）へ渡す値。user=デバイスの設定に従う */
export type NativeOrientation = 'portrait' | 'user' | 'sensor';

/** 設定と全画面かどうかから、ネイティブの向きを決める（純粋関数）。知らない値は既定と同じ */
export function nativeOrientation(mode: OrientationMode, mediaFullscreen: boolean): NativeOrientation {
  if (mode === 'sensor') return 'sensor';
  if (mode === 'portrait') return 'portrait';
  if (mode === 'media') return mediaFullscreen ? 'sensor' : 'portrait';
  return 'user';
}
