// アイコンの登録簿は、共有の UI 部品（@3pino/ui-kit-web/icons）にある。名前の引き方は次の順:
//   1. 本体の独自のアイコン（disnans-logo。線画は ui-kit-web の brandIcons から読む）
//   2. プラグインが登録したもの（addIcon、プラグインの icon.svg は plugin:<id>）
//   3. Lucide
// ここは、これまでの取り込み先を変えないための再エクスポート元で、本体の独自のアイコンを定義する。
// disnans-logo を使う部品（AppIcon・NavBar）は、このモジュールを取り込んで、定義されてから描くようにする
import { BRAND_ICONS } from '@3pino/ui-kit-web/brandIcons';
import { defineBuiltinIcon } from '@3pino/ui-kit-web/icons';

export * from '@3pino/ui-kit-web/icons';

defineBuiltinIcon('disnans-logo', BRAND_ICONS['disnans-logo']);
