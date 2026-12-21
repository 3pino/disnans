# 開発の手引き

Disnans の開発・リリースの手順です。利用・運用の説明は [README.md](README.md) にあります。

## 開発環境

```sh
# サーバー（開発モード。隣に clone した 3pino/pino-works-server で動かす。接続先は http://127.0.0.1:8100/disnans）
(cd ../pino-works-server && PINO_DEV=1 cargo run -p pino-works-server)
cd app && npm install && npm run tauri:dev # クライアント（Tauri のウィンドウ。vite dev は自動で起動する）
```

製品として動くのは Tauri 版（Windows・Linux・Android）だけです。`vite dev` を通常のブラウザーで開いて使う経路は、製品としては対応しません（`npm run dev` は Tauri の接続先と、テストの Chromium から読むためのものです）。Linux で `tauri dev` を動かすには WebKitGTK・GStreamer などの開発用パッケージが要ります（一覧は `.github/workflows/ci.yml` の apt の行）。

デスクトップ版では、配布版でも `Ctrl+Shift+I` で開発者ツールを開けます。

## CLI

Rust の共通クライアント基盤と、読み取り用 CLI を追加しています。旧設定・下書きは読戻し確認後に移行し、移行や保存の失敗は通知します。GUI の通信と Android の保存先は従来のままです。Windows の `.exe` と Linux の `.deb` には CLI を同梱しています（インストールの説明は上の「アプリを入れる」を参照）。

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

`npm run tauri dev` と `tauri build` は、本物の CLI を自動で置きます。

`--dev-user` は開発サーバー専用です。本番では省略し、GUI と同じ Tailscale のサーバーへ接続します。接続先は `config set-server <URL>` で保存でき、`--server` は一時指定です。GUI で接続先の外部変更を検出しても、確認なしに別サーバーへ接続しません。JSON 出力には個人データが含まれるため、共有時は内容を確認してください。

詳しくは [CLI の説明](crates/cli/README.md)、[共通基盤の境界](crates/client-core/README.md) を参照してください。

## テスト

| 対象 | コマンド |
|---|---|
| クライアント(型・Svelte) | `cd app && npm run check` |
| クライアントの単体テスト | `cd app && npx vitest run` |
| Rust | `cargo test --workspace` |
| Chromium での DOM 測定・タッチ・マウス操作(手動) | `app/scripts/touch-check.mjs`。`npx vite build --outDir /tmp/tc-dist` のあと `npx vite preview --outDir /tmp/tc-dist --port 5198` を起動し、`app` の中で `CHROME_BIN=<chrome-headless-shell のパス> DISNANS_URL=http://127.0.0.1:5198 node scripts/touch-check.mjs`(デスクトップ: 実際のマウス・ダブルクリック・キー)と、同じコマンドに `TOUCH_PLATFORM=android` を付けたもの(Android: 実際のタッチ・長押し)の 2 回を実行する。Tauri の IPC(`window.__TAURI_INTERNALS__` と `__APP_PLATFORM__`)を `scripts/touch-fixture.mjs` が CDP で読み込み前に差し込み、共有フォルダは仮のサーバー(メモリ上のフォルダと仮想の `.trash/`)から返す。サーバー・Tauri は要らない。矩形とイベント、押せるか(上に何も被らないか)を確かめる(見た目は目で確かめる)。fixture か仮のサーバーに無い IPC・REST を本体が呼ぶと失敗にする。足すときは `touch-fixture.mjs` の `handlers` か `touch-check.mjs` の仮サーバーへ(`TOUCH_DEBUG=1` で呼ばれた IPC を表示)。ソース編集中の `vite dev` は再読み込みで不安定になるので、固定して測る |
| 文書のリンク・アンカー | `npx --yes -p github:3pino/works#v0.21.0 check-docs`（[3pino/works](https://github.com/3pino/works)） |
| 誤字・文言の決まり（「端末」ではなく「デバイス」） | `npx --yes -p github:3pino/works#v0.21.0 check-typos` |
| commit の前の誤字・画面の言葉（ステージした内容） | 一度だけ `git config core.hooksPath .githooks`（`.githooks/pre-commit` が `check-typos --staged` を動かす） |
| Chromium での拡大表示枠の安全領域（合成の矩形） | `cd app && node scripts/lightbox-safearea-check.mjs`。実際の LightboxView と画面共有の表示を載せ、矩形だけを検査する（写真・画面取得・実機は使わない）。 |
| Chromium でのナビバーと全画面の view（実タッチ・矩形） | `cd app && node scripts/nav-bar-check.mjs`。`CHROME_BIN` と `DISNANS_URL`（開発サーバー。古いものを使い回さない）を指定する。同梱の Fixplor を読み込んで、矩形だけを検査する。 |
| Chromium での画面共有の符号化（合成画面だけ） | `cd app && node scripts/screen-codec-check.mjs`。減色の誤差と PNG・WebP の大きさを測る。実通信量は保証しない。 |
| Chromium での部品 UI（フィードバック） | `cd app && node scripts/feedback-ui-check.mjs`。部品の矩形と DOM だけを検査する（スクリーンショット・メディアは使わない）。`FEEDBACK_UI_DEBUG=1` で Chromium のログを出す。 |
| 上の Chromium の検査の実行ファイル | 環境変数 `CHROME_BIN`（旧名 `CHROME`）。無ければ puppeteer のキャッシュ（`~/.cache/puppeteer/chrome-headless-shell/`）の一番新しい版。共通部分は `app/scripts/cdp.mjs`。 |

## ドキュメント

文書の一覧は [docs/README.md](docs/README.md)(目次はここだけ)。API の型は [crates/shared](crates/shared)(`cargo test -p disnans-shared` で TypeScript の型を `app/src/lib/protocol/` に生成)。

書き方の決まり:

- 設計・提案の文書は、冒頭に 1 行で状態を書く: `状態: 確定(実装済み)` / `状態: 設計案(未実装)` / `状態: 保留`。確定と案を同じ文書に混ぜない(案は `development/proposals/`)
- 版や日付付きの履歴は書かない(git が持つ)
- 「端末」は使わない。クライアントの機械は「デバイス」、コマンドを打つ画面は「ターミナル」
- 「ふつう」「かんたん」「ちょっと」など曖昧な言い方は避け、具体的に書く
- 句読点と括弧は全角(、。（）)で統一する
- 1 ファイルは 300 行までを目安にする。超えたら分ける
- 文書を足したら `docs/README.md` の目次に載せ、`check-docs` を通す

## リリース

1. `npx --yes -p github:3pino/works#v0.21.0 release-version bump <version>` で、版を持つファイル（ルートの `Cargo.toml` の workspace の `version`、`app/src-tauri/tauri.conf.json`、`app/src-tauri/Cargo.toml`、`app/package.json` とその lock）を同じ値に上げ、2 つの `Cargo.lock` も更新して、コミットする（対象のファイルは `scripts/version-files.txt`。タグとの照合も、CI の照合も、同じ一覧を使う）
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

1. `cd app && npm run core:bump`: Fixplor の、本体の API で動く最新のリリースを探して、lock を書き換える（確認だけは `npm run core:check`。新しい版があれば終了コード 1）。
2. `npm run check` と `npx vitest run` と `npm run build` を通す。
3. 差分（版・manifest・sha256）を見て、通常の手順（上の手順 2）でリリースする。


