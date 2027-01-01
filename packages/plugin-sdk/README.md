# @disnans/plugin-sdk

最終更新: v0.2.96

Disnans のプラグインを書くための型定義（ホスト API バージョン 21）。

- `index.d.ts`: ホスト API の型。グローバルの `disnans` と、名前空間 `Disnans`（`Disnans.Session` など）を宣言する
- 実行時のコードは入っていない。ホスト API の実体は Disnans 本体がグローバルの `disnans` として用意する
- v12 では `disnans.call.addButton({ ..., location: 'view' })` を使うと、ボタンを通話画面にのみ表示できる（省略時は従来どおり通話バーと通話画面の両方）
- v21 で、共有フォルダに `dragOut`（Android。ファイルを他のアプリへドラッグする）が加わりました。
- v20 で `registerView(type, factory, { layout: 'full' })`（全画面の view）が加わりました。`ui.navItem` は、ナビへ自動では出なくなりました（コマンド。利用者がナビバーの設定で追加します）。内蔵の「ファイル」（`app:open-files`・`ui.openFiles`）は削除されました。
- v19 で共有フォルダに `url`（同期・項目から）/ `upload`（進みと中止）/ `size` / `caps` / ゴミ箱を、`ui` に `navItem`（コマンドとして登録。ナビへは利用者が追加する）/ `openLightbox` / `renderPdfThumb` / `openSearch` / `clipboard` / `saveBlob` / `pickSharedFiles` / `osDrop` を、`toast` に操作（action）を、`disnans.chat.registerLinkOpener` と `session.onServerChange` を、セッションのない `registerView` / `openView(type)` を、`legacyData` を足した（削除・意味の変更はない）。`saveBlob` の Tauri は未対応（サーバーの URL は `download` を使う）。`app.platform`（読み取り）と、`clipboard` の `peek` / `textName` を足した
- v18 で `ui` に `iconButton` / `section` / `statusLine` / `slider` / `menu` / `modal` を追加した（削除・意味の変更はない）。
- v17 で画面のキャプチャ（`disnans.screenCapture`）とピクチャーインピクチャー（`disnans.pip`）を削除した。画面共有は本体の標準機能になった（→ [`development/design/call-screen.md`](../../development/design/call-screen.md)）。v16 の `callRelay` も同時に削除
- v15 で共有フォルダ（`this.files`。`list` / `stat` / `read` / `write` / `mkdir` / `remove` / `move` / `copy` / `onChange`）を使えるようにした。使うには manifest.json の `permissions` に `"files"` を入れ、`minApiVersion` を `15` にする（→ [`docs/plugins/README.md`](../../docs/plugins/README.md) の「共有フォルダ」）
- v14 で本体の例外は `disnans.PluginError`（`code` 付き）にそろえた。`disnans.VersionConflictError` はその一種。v13 でスレッドの API を削除した。manifest の `apiVersion`（任意）と、削除・変更の警告は [`docs/plugins/README.md`](../../docs/plugins/README.md) の「互換」を見る
- 作り方のガイドは [`docs/plugins/README.md`](../../docs/plugins/README.md)、実例は [`examples/dice/`](../../examples/dice/)

## 素の JS で使う（ビルドなし）

`main.js` の先頭に次の2行を書くと、エディタ（VS Code など）で補完と型チェックが効く。

```js
// @ts-check
/// <reference path="../../packages/plugin-sdk/index.d.ts" />

const { Plugin } = disnans;

export default class MyPlugin extends Plugin {
  onload() {
    this.addSlashCommand({
      name: 'hello',
      description: 'あいさつする',
      run: () => disnans.ui.toast(`こんにちは、${this.app.me.display_name} さん`),
    });
  }
}
```

`reference path` は、`main.js` から見た `index.d.ts` の場所に合わせて書き換える。
JSDoc では `/** @type {Disnans.Session<MyState>} */` のように、名前空間 `Disnans` の型を使える。

コマンドラインで型チェックするなら、プラグインのフォルダに `tsconfig.json` を置く（`examples/dice/tsconfig.json` を参照）。

```sh
npx tsc -p path/to/my-plugin
```

## TypeScript で書く

`disnans` はグローバルなので、`import` は要らない（書かない）。型定義を読み込ませればよい。
ビルドの出力は、**ES モジュール1ファイル**（`main.js`）で、`export default` が残っていること。

### フォルダの例

```
my-plugin/
├── package.json
├── tsconfig.json
├── src/
│   └── main.ts
├── manifest.json
├── styles.css        # 任意
└── main.js           # ビルドの出力（これを配布する）
```

### tsconfig.json

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "strict": true,
    "noEmit": true
  },
  "include": ["src", "path/to/disnans/packages/plugin-sdk/index.d.ts"]
}
```

`path/to/disnans` は disnans のリポジトリの場所。npm で入れる場合は
`npm i -D file:path/to/disnans/packages/plugin-sdk` として、`include` の代わりに
`"types": ["@disnans/plugin-sdk"]` を `compilerOptions` に書く。

### src/main.ts

```ts
type CounterState = { schema: 1; count: number };

export default class CounterPlugin extends disnans.Plugin {
  onload() {
    this.addSlashCommand({
      name: 'counter',
      description: 'みんなで数えるカウンター',
      run: async () => {
        const session = await this.sessions.create<CounterState>({
          state: { schema: 1, count: 0 },
          card: { title: 'カウンター', text: '0' },
        });
        this.openView('counter', session);
      },
    });
    this.registerView<CounterState>('counter', (session) => ({
      onOpen: (el) => {
        el.textContent = String(session.state.count);
      },
    }));
  }
}
```

### esbuild（最小）

```sh
npm i -D esbuild typescript
```

```jsonc
// package.json
{
  "private": true,
  "type": "module",
  "scripts": {
    "build": "esbuild src/main.ts --bundle --format=esm --target=es2022 --outfile=main.js",
    "watch": "esbuild src/main.ts --bundle --format=esm --target=es2022 --outfile=main.js --watch",
    "check": "tsc -p ."
  }
}
```

- `--format=esm` で ES モジュールとして出す（`export default` が残る）
- `--bundle` で、npm のライブラリを使ってもすべて1ファイルにまとまる
- esbuild は型をチェックしないので、型チェックは `npm run check`（`tsc`）で行う
- プラグインのフォルダを開発用フォルダの中に置いて `npm run watch` すると、保存のたびに `main.js` が書き換わり、アプリがホットリロードする

### Vite を使う場合

```ts
// vite.config.ts
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: '.',
    emptyOutDir: false, // manifest.json などを消さない
    lib: { entry: 'src/main.ts', formats: ['es'], fileName: () => 'main.js' },
  },
});
```

## 型の要点

| 型 | 内容 |
|---|---|
| `Disnans.Host` | グローバルの `disnans`（`Plugin`, `ui`, `PluginError`, `VersionConflictError`, `apiVersion`） |
| `Disnans.Files` / `Disnans.SharedEntry` | 共有フォルダ（`this.files`、v15。権限 `files` が要る） |
| `Disnans.Plugin` | 継承するクラス。`add*` / `register*` / `sessions` / `notify` / `loadData` など |
| `Disnans.Session<S>` | セッション。`state` の型を `S` で指定する |
| `Disnans.View` | パネルに出す画面（`onOpen` / `onClose` / `title`） |
| `Disnans.Ui` | 本体と同じ見た目の部品 |
| `Disnans.PluginError` | 本体が投げる例外。`code`（機械向けの語）と `message`（v14） |
| `Disnans.VersionConflictError` | `session.update` が他の人の更新とぶつかったときのエラー（`PluginError` の一種。code は `version_conflict`） |
