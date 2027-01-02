# プラグインの作り方

最終更新: v0.2.109

Disnans のプラグインは、 JavaScript で書かれます。
このガイドは、実例の **ダイス**（[`examples/dice/`](../../examples/dice/)）を題材に説明します。
ダイスはホスト API をひととおり使っているので、迷ったら `main.js` を読むのが早道です。

| ダイスでできること | 使っている API |
|---|---|
| `/dice 2d6` でサイコロを用意する（補完に候補が出る）。Ctrl+Shift+D・コマンドパレットからも | `addCommand`（`icon`・`hotkey`・`slash`・`args`・`suggestArgs`） |
| コマンドパレットの「20面のサイコロを用意する」 | `addCommand`（ホットキーもスラッシュコマンドもないもの） |
| 「＋」メニューの「サイコロ（2d6）」 | `addComposerAction`（Lucide のアイコン `dices`） |
| サイコロのアイコン | manifest の `icon` と、コマンド・パネルなどの `icon`（Lucide の `dice-5`） |
| パネルの画面（「結果」「使い方」のタブ） | `registerView` / `openView`、`View.title` / `View.icon`、`panel.setTitle` / `setIcon`、`ui.navbar` / `ui.button` / `ui.icon` / `ui.divider` |
| 振ると全員の画面に結果が出て、カードが書き換わる | `sessions.create`、`session.update`（楽観ロックと `VersionConflictError` のやり直し）、`session.onChange` |
| 振っている間、見ている人の画面でもサイコロが揺れる | `session.emit` / `session.on`、`registerInterval`（演出のタイマー）、`registerDomEvent`（裏に回ったら演出をやめる） |
| チャットのカードの見た目 | `registerCardRenderer` |
| 設定（既定のサイコロ・振る前の確認・出目の演出・初期値に戻す） | `addSettingTab`、`loadData` / `saveData`、`ui.setting` / `ui.segmented` / `ui.toggle` / `ui.confirm` |
| スタイル | `styles.css`（本体の CSS 変数） |


- 仕組みと配り方は、このファイルの各章と [REST API](../api/rest.md)
- 型定義: [`packages/plugin-sdk/index.d.ts`](../../packages/plugin-sdk/index.d.ts)
- UI 部品（`disnans.ui`）とアイコン: [ui.md](ui.md)
- ホスト API のバージョン: **21**（`disnans.apiVersion`）。どの版で何が増えたかは [distribution.md の「API を追加した版」](distribution.md#api-を追加した版)
- 通話・画面共有はアプリ本体の標準機能です。通話に別の操作を足す拡張は `disnans.call` で作れます（→ [通話の拡張 API](call.md#通話の拡張-apidisnanscallv8)）

## 目次

読む順序は、この README の「5分で動かす」→ 基本 → 必要なものです。

| 文書 | 内容 |
|---|---|
| この README | 5分で動かす |
| [basics.md](basics.md) | manifest.json・main.js の書き方・ライフサイクル・ホスト API の一覧 |
| [commands.md](commands.md) | コマンド（パレット・ホットキー・スラッシュ）・＋メニュー・メッセージの操作とタイムライン |
| [views.md](views.md) | view・カード・セッションと楽観ロック・エラー・開いている人 |
| [runtime.md](runtime.md) | 一時的なイベント・ステータス欄・バックグラウンド・通知・設定タブ・共有フォルダ・保存 |
| [call.md](call.md) | 通話の拡張 API |
| [styles.md](styles.md) | 見た目（CSS）・TypeScript で書く |
| [distribution.md](distribution.md) | 配布・更新・削除・オン/オフ・互換（apiVersion）・注意点 |
| [ui.md](ui.md) | `disnans.ui`（部品）とアイコン |

---

## AI に作らせる

AI に「`3pino-works disnans plugin guide` を読んで」と伝えて、作りたいものを説明します。AI が CLI でひな型を作り、起動中の Disnans で動かし、エラーを確認します。

`3pino-works disnans` は [Pinohub](https://github.com/3pino/pinohub) v0.3.29 以降のコマンドです。それが無いときは、PC に入る `disnans` を直に使います。

## 5分で動かす

### 1. 開発用フォルダを決める

PC 版（Windows / Linux）の **設定 → プラグイン → 開発用フォルダ** で、フォルダを選びます（例: `~/disnans-plugins`）。
このフォルダの中のプラグインは、**自分のデバイスでのみ**動きます。

> Android には開発用フォルダはありません。ファイルを選んで直接配布できます。

### 2. プラグインのフォルダを作る

`3pino-works disnans plugin new hello` で、開発用フォルダに次のひな型ができます。手で作ってもかまいません。

```
~/disnans-plugins/
└── hello/
    ├── manifest.json
    └── main.js
```

ダイスを試すなら、`examples/dice/`（`manifest.json`・`main.js`・`styles.css`）をそのまま開発用フォルダにコピーしてもかまいません。

### 3. manifest.json と main.js を書く

```json
{
  "id": "hello",
  "name": "あいさつ",
  "version": "0.1.0",
  "description": "/hello であいさつする",
  "author": "あなたの名前",
  "minApiVersion": 1
}
```

```js
// @ts-check
const { Plugin } = disnans;

export default class HelloPlugin extends Plugin {
  onload() {
    this.addSlashCommand({
      name: 'hello',
      description: 'あいさつする',
      run: () => disnans.ui.toast(`こんにちは、${this.app.me.display_name} さん`),
    });
  }
}
```

### 4. 試す（ホットリロード）

アプリが自動で読み込みます。入力欄で `/` と打つと `/hello` が補完に出るので、送信してみてください。
`main.js` や `styles.css` を保存すると、アプリが自動で読み込み直します（古いほうの `onunload()` を呼んでから、新しいほうを読み込む）。

読み込みに失敗したり、`onload()` で例外が出たりしたときは、設定のプラグイン一覧にエラーが出ます。本体は動き続けます。
`3pino-works disnans plugin list` でも、同じエラーが分かります。動いている間のエラーと `console.log` は、`3pino-works disnans dev logs` か開発者ツール（DevTools）のコンソールで見られます。

### 5. 配布する

**設定 → プラグイン** の一覧で、そのプラグインの **[配布]** を押し、**みんなに配布** か **自分のみに配布** を選びます。
サーバーに上がり、つながっている全員（自分専用なら、自分のすべてのデバイス）のクライアントで動き始めます。

直したら、`version` を上げてもう一度 [配布] を押すと更新になります。

