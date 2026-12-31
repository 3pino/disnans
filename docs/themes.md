# テーマ

最終更新: v0.2.106-beta.2

PC の Disnans のテーマは、全アプリ共通の CSS ファイルです。「設定」→「テーマ」で選びます。作り方と CSS 変数は、[テーマの作り方](https://github.com/3pino/works/blob/main/docs/themes.md)。以前に配布したテーマと使用中のテーマは、PC の Disnans を開くとファイルになります。

## Android

Android の Disnans は、配布されたテーマを「設定」→「外観」で選択します。選択は、同じアカウントの Android で共有します。

テーマは、次のフォルダです。[プラグインと同じ方法](plugins/distribution.md)で配布します。実例は [`examples/theme-sakura/`](../examples/theme-sakura/)。

```text
theme-sakura/
├── manifest.json
├── theme.css
└── icon.svg        # 任意
```

`manifest.json`:

```json
{
  "id": "theme-sakura",
  "type": "theme",
  "name": "さくら",
  "version": "1.0.0",
  "description": "桜色のアクセントと、少し暖かいグレー",
  "author": "sanpino",
  "icon": "flower-2"
}
```

| 項目 | 必須 | 内容 |
| --- | --- | --- |
| `id` | ○ | 英小文字・数字・ハイフン（2〜32 文字）。プラグインとテーマを通して、サーバー内で一意 |
| `type` | ○ | `"theme"` |
| `name` | ○ | 表示名 |
| `version` | ○ | 更新のときに上げる |
| `description`・`author` | | 一覧に出る説明・作った人 |
| `icon` | | 一覧の Lucide のアイコン名。`icon.svg` があれば、そちらを使う |

配布できるのは `manifest.json`・`theme.css`・`icon.svg` のみで、合計 5 MB までです。

Android の `theme.css` では、`:root[data-app]` は使えません。ライトとダークは、次の 3 つに分けて書きます。

```css
/* ライト */
:root {
  --accent: oklch(0.49 0.15 355);
}
/* ダーク（自動で、デバイスがダークのとき） */
@media (prefers-color-scheme: dark) {
  :root:not([data-theme='light']) {
    --accent: oklch(0.8 0.1 355);
  }
}
/* ダーク（設定で選択したとき） */
:root[data-theme='dark'] {
  --accent: oklch(0.8 0.1 355);
}
```
