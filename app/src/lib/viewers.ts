// 拡大表示で見られるファイルの種類（disnans の見分け方）。部品と型は @3pino/viewer-kit-web/viewers。
// 新しい種類を足すときは、ここの VIEWER_RULES に見分け方を足し、部品を components/Lightbox.svelte の viewers に登録する

import { isTextName } from '@3pino/viewer-kit-web/viewers/textKinds';
import { isImage, isPdf, isVideo } from './fileLink';
import type { LightboxItem, ViewerKind } from '@3pino/viewer-kit-web/viewers/types';

export type { ViewerKind, TapMode, ViewerProps } from '@3pino/viewer-kit-web/viewers/types';

/** 見分け方（上から順に見る） */
const VIEWER_RULES: { kind: ViewerKind; match: (name: string, mime?: string | null) => boolean }[] = [
  { kind: 'image', match: isImage },
  { kind: 'pdf', match: isPdf },
  { kind: 'video', match: isVideo },
  // 文字: 種類（mime）か拡張子が文字と分かるものだけ。知らない拡張子は、ダウンロードのまま（Fixplor は中身を読んで決めるが、チャットの添付は開く前に分かるものに限る）
  { kind: 'text', match: isTextName },
];

/** このファイルを拡大表示で見られるなら、その種類（見られなければ null） */
export function viewerKind(name: string, mime?: string | null): ViewerKind | null {
  return VIEWER_RULES.find((r) => r.match(name, mime))?.kind ?? null;
}

/** 動画の 1 件。alt はファイル名（プレイヤーが音のみのファイルを見分けるのと、保存に使う） */
export function videoLightboxItem(name: string, url: string): LightboxItem {
  return { src: url, alt: name, downloadUrl: url, kind: 'video' };
}

/**
 * 画像・動画でない添付・ファイルリンクを、拡大表示で見せるときの 1 件。いまは文字（色付き）だけ。見せられないもの（画像と動画は別の道、PDF・他のファイル）は null で、ダウンロードにする。
 * 前後の切り替えは無い（チャットの一覧は画像と動画だけ）
 */
export function textLightboxItem(name: string, url: string, mime?: string | null): LightboxItem | null {
  if (viewerKind(name, mime) !== 'text') return null;
  return { src: url, alt: name, downloadUrl: url, kind: 'text' };
}
