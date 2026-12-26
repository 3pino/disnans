# 開発の手引き

最終更新: v0.2.99-beta.1

Disnans の開発・リリースの手順です。利用・運用の説明は [README.md](README.md) にあります。

## 開発環境

```sh
# サーバー（開発モード。隣に clone した 3pino/pino-works-server で動かす。接続先は http://127.0.0.1:8100/disnans）
(cd ../pino-works-server && PINO_DEV=1 cargo run -p pino-works-server)
cd app && npm install && npm run tauri:dev # クライアント（Tauri のウィンドウ。vite dev は自動で起動する）
```

製品の GUI は Tauri 版（Windows・Linux・Android）のみです。`npm run dev` は Tauri と Chromium のテストから使います。通常のブラウザでの利用はサポートしません。Linux で `tauri dev` を動かすには WebKitGTK・GStreamer などの開発用パッケージが要ります（一覧は `.github/workflows/ci.yml` の apt の行）。

デスクトップ版では、配布版でも `Ctrl+Shift+I` で開発者ツールを開けます。

## CLI

CLI・TUI と GUI は Rust のクライアント基盤を共有します。CLI は履歴の取得・送信・共有フォルダの操作などに対応し、Windows の `.exe` と Linux の `.deb` に同梱されます（[インストール](README.md#2-アプリを入れる)）。デスクトップ GUI は下書きも共有します。

別ターミナルで開発サーバーを起動したうえで、次を実行します。

```sh
cargo run -p disnans-cli -- --server http://127.0.0.1:8100/disnans --dev-user alice me --json
cargo run -p disnans-cli -- --server http://127.0.0.1:8100/disnans --dev-user alice messages --json
```

`app/src-tauri` の `cargo test` / `clippy` を直接動かすには、先に CLI の配置物（`app/src-tauri/binaries/`、Git に入らない）が要ります。ビルドスクリプトがその存在を確かめるためです。

```sh
node scripts/prepare-cli.mjs --stub   # 空のプレースホルダ（テストと clippy 用。インストーラには使えない）
node scripts/prepare-cli.mjs          # 本物の CLI を release で作って置く
```

`npm run tauri:dev` と `npm run tauri:build` は、デスクトップ用の CLI を自動で用意します。

`--dev-user` は開発サーバー専用です。本番では省略します。接続先は Pinohub のサーバーで、Disnans に接続先の設定はありません。開発サーバーには、CLI・TUI は `--server <URL>`、PC の GUI と CLI は環境変数 `PINOHUB_SERVER_URL`（例: `http://127.0.0.1:8100`。`/disnans` は付けません）で接続します。Android は、Pinohub のサーバーを切り替えます。JSON 出力には個人データが含まれるため、共有時は内容を確認してください。

詳しくは [CLI の説明](crates/cli/README.md)、[共通基盤の境界](crates/client-core/README.md) を参照してください。

## テスト

| 対象 | コマンド |
|---|---|
| クライアント(型・Svelte) | `cd app && npm run check` |
| クライアントの単体テスト | `cd app && npx vitest run` |
| Rust | `cargo test --workspace` |
| Chromium での DOM 測定・タッチ・マウス操作(手動) | `app/scripts/touch-check.mjs`。`npx vite build --outDir /tmp/tc-dist` のあと `npx vite preview --outDir /tmp/tc-dist --port 5198` を起動し、`app` の中で `CHROME_BIN=<chrome-headless-shell のパス> DISNANS_URL=http://127.0.0.1:5198 node scripts/touch-check.mjs`(デスクトップ: 実際のマウス・ダブルクリック・キー)と、同じコマンドに `TOUCH_PLATFORM=android` を付けたもの(Android: 実際のタッチ・長押し)の 2 回を実行する。Tauri の IPC(`window.__TAURI_INTERNALS__` と `__APP_PLATFORM__`)を `scripts/touch-fixture.mjs` が CDP で読み込み前に差し込み、共有フォルダは仮のサーバー(メモリ上のフォルダと仮想の `.trash/`)から返す。サーバー・Tauri は要らない。矩形とイベント、押せるか(上に何も被らないか)を確かめる(見た目は目で確かめる)。fixture か仮のサーバーに無い IPC・REST を本体が呼ぶと失敗にする。足すときは `touch-fixture.mjs` の `handlers` か `touch-check.mjs` の仮サーバーへ(`TOUCH_DEBUG=1` で呼ばれた IPC を表示)。ソース編集中の `vite dev` は再読み込みで不安定になるので、固定して測る |
| 文書のリンク・アンカー | `npx --yes -p github:3pino/works#v0.28.0 check-docs`（[3pino/works](https://github.com/3pino/works)） |
| 誤字・文言の決まり（「端末」ではなく「デバイス」） | `npx --yes -p github:3pino/works#v0.28.0 check-typos` |
| commit の前の誤字・画面の言葉（ステージした内容） | 初回に一度のみ `git config core.hooksPath .githooks`（`.githooks/pre-commit` が `check-typos --staged` を動かす） |
| push の前の CI の検査（コンパイルの要らないもの） | `.githooks/pre-push` が `check-push` を動かす |
| Chromium での拡大表示枠の安全領域（合成の矩形） | `cd app && node scripts/lightbox-safearea-check.mjs`。実際の LightboxView と画面共有の表示を載せ、矩形のみを検査する（写真・画面取得・実機は使わない）。 |
| Chromium でのナビバーと全画面の view（実タッチ・矩形） | `cd app && node scripts/nav-bar-check.mjs`。`CHROME_BIN` と `DISNANS_URL`（開発サーバー。古いものを使い回さない）を指定する。同梱の Fixplor を読み込んで、矩形のみを検査する。 |
| Chromium での画面共有の符号化（合成画面のみ） | `cd app && node scripts/screen-codec-check.mjs`。画像と動画の送る量・画質・1 枚の遅れ・CPU を比べる。実通信量は保証しない。 |
| Chromium での部品 UI（フィードバック） | `cd app && node scripts/feedback-ui-check.mjs`。部品の矩形と DOM のみを検査する（スクリーンショット・メディアは使わない）。`FEEDBACK_UI_DEBUG=1` で Chromium のログを出す。 |
| 上の Chromium の検査の実行ファイル | 環境変数 `CHROME_BIN`（旧名 `CHROME`）。無ければ puppeteer のキャッシュ（`~/.cache/puppeteer/chrome-headless-shell/`）の一番新しい版。共通部分は `app/scripts/cdp.mjs`。 |

## ドキュメント

[docs/README.md](docs/README.md) は利用者・外部連携向けです。本体の実装済みの設計は `development/` に置きます。手書きの Markdown は、内容を確認してから最初のタイトルの直後に最新公開版を `最終更新: vX.Y.Z` と記します。利用者向けの文書は利用ガイドに、開発用の文書はここに追加し、`check-docs` を通してください。

- [アーキテクチャ](development/design/architecture.md): GUI・CLI/TUI・共通データ・共有パッケージの分担
- [設定の保存先](development/design/settings-storage.md)、[設定とナビバーの共通構造](development/design/ui-tree.md)、[TUI の部品と色](development/design/tui.md)
- [Android の通話](development/design/android-call.md)、[標準の画面共有](development/design/call-screen.md)
- [入力欄](development/design/composer.md)、[ファイルの保存](development/design/file-download.md)、[同梱プラグイン](development/design/core-plugins.md)
- [UI 部品](app/src/components/ui/README.md)、[表示のテストデータ](crates/client-core/tests/fixtures/view/README.md)、[補完のテストデータ](crates/client-core/tests/fixtures/suggest/README.md)

API の型の定義は [crates/shared](crates/shared) にあります。`cargo test -p disnans-shared` で TypeScript の型を `app/src/lib/protocol/` に生成します。

## リリース

1. `npx --yes -p github:3pino/works#v0.28.0 release-version bump <version>` で、版を持つファイル（ルートの `Cargo.toml` の workspace の `version`、`app/src-tauri/tauri.conf.json`、`app/src-tauri/Cargo.toml`、`app/package.json` とその lock）を同じ値に上げ、2 つの `Cargo.lock` も更新して、コミットする（対象のファイルは `scripts/version-files.txt`。タグとの照合も、CI の照合も、同じ一覧を使う）
2. `wip` ブランチへ push し、CI が成功して `master` に反映されたことを確かめる
3. `git tag v<version> && git push origin v<version>`

GitHub Actions が Android / Windows / Linux 版をビルドし、Releases に公開します。Windows と Linux の成果物は、公開の前に同梱の CLI（PATH への追加と削除、`.deb` の `/usr/bin/disnans`）を確かめてから公開されます。GUI と CLI/TUI は同じ版で配布します。署名の鍵は GitHub の Secrets と管理者の `~/.config/disnans-keys/` にあります（**鍵はなくさないこと**。Android の鍵をなくすと、全員がアンインストールして入れ直す必要があります）。

### サーバー

サーバーは [3pino/pino-works-server](https://github.com/3pino/pino-works-server) の `crates/disnans` にあり、そちらでリリースする（本番は自動更新）。ここでは CLI のテストが、そのサーバーをタグで固定して読む（`crates/cli/Cargo.toml`。Android の通話の相互接続試験も同じ版のリリースを使う）。そのサーバーは、このリポジトリの `crates/shared` を使う（ルートの `Cargo.toml` の `[patch]`）。

プロトコル（`crates/shared`）を変えるとき:

1. ここで `crates/shared` とクライアントを直してリリースする
2. pino-works-server で `disnans-shared` のタグを上げ、サーバーを直してリリースする
3. ここで `crates/cli/Cargo.toml` の pino-works-server のタグを上げる

### 同梱のコアプラグイン（Fixplor）の版上げ

同梱の「ファイル」（Fixplor）は `app/core-plugins.lock.json` の版で固定しています（sha256 で確かめて取るため）。新しい版に上げるには:

1. `cd app && npm run core:bump`: Fixplor の、本体の API で動く最新のリリースを探して、lock を書き換える（確認のみなら `npm run core:check`。新しい版があれば終了コード 1）。
2. `npm run check` と `npx vitest run` と `npm run build` を通す。
3. 差分（版・manifest・sha256）を見て、通常の手順（上の手順 2）でリリースする。


