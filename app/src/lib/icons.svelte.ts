// アイコンの登録簿は、共有の UI 部品（@3pino/ui-kit-web/icons）にある。名前の引き方は次の順:
//   1. 本体の独自のアイコン（disnans-logo。ここで定義する）
//   2. プラグインが登録したもの（addIcon、プラグインの icon.svg は plugin:<id>）
//   3. Lucide
// ここは、これまでの取り込み先を変えないための再エクスポート元で、本体の独自のアイコンを定義する。
// disnans-logo を使う部品（AppIcon・NavBar）は、このモジュールを取り込んで、定義されてから描くようにする
import { defineBuiltinIcon } from '@3pino/ui-kit-web/icons';

export * from '@3pino/ui-kit-web/icons';

// アプリのロゴ（app/public/icon.svg と同じ形）。Lucide のアイコンと並べて使えるように作ってある
defineBuiltinIcon('disnans-logo', {
  body: '<path d="M4 6.708V17.333a2 2 0 0 1-.4 1.2L2.2 20.4a1 1 0 0 0 1.057 1.567l3.413-.998a2 2 0 0 1 1.099.092A10 10 0 1 0 4.5 5.386A2 2 0 0 0 4 6.708z"/>',
  attrs: {},
});
