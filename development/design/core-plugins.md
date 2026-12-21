# コアプラグイン（同梱のプラグイン）

最終更新: ver.0.2.96

エクスプローラー（「ファイル」）は、本体ではなくプラグイン（Fixplor）として同梱している。同梱と読み込みの仕組みは [architecture.md](architecture.md#コアプラグイン同梱のプラグイン)。この文書は、決まりと、版の上げ方と、プラグイン側の作り方。

## 決まり

コアプラグインは、次の 4 条件をすべて満たすもの。利用者はオン・オフできない。

- 同じ plugin API（`disnans.*`）だけを使う。本体の内部（`app/src/**`）を import しない
- アプリに同梱する
- 本体と同時に更新する
- 設定のプラグイン一覧に出す（「本体に同梱」と表示する）

作り方は、Svelte のまま、プラグイン用にビルドして同梱する。命令型 DOM への書き直しはしない。TUI と共有することは条件にしない（宣言的な木への移行は取り下げた。[ideas.md](../proposals/ideas.md)）。

| 呼び方 | 何か | 更新 | オン・オフ | 権限 |
| --- | --- | --- | --- | --- |
| 本体 | `app/src/` の Svelte と Rust。内部のストア・部品を自由に使う | アプリ | なし | 制限なし |
| コアプラグイン | plugin API だけで書かれた、アプリ同梱のプラグイン（例: エクスプローラー） | 本体と同時 | させない | manifest の `permissions` を書く。利用者への確認はしない（アプリと同じ署名の範囲） |
| サードパーティ | サーバーから配布される JS（と CSS）。ダイスなど | 個別 | できる（デバイスごと） | manifest の `permissions` を宣言（現状は `files` のみ。[plugins/runtime.md](../../docs/plugins/runtime.md)） |

- 本体に残すもの: 画面のレイアウト（`Shell`）・ナビバー・履歴（`navHistory`）・認証・接続・チャット。コアプラグインに向くのは、1 つの画面とその状態
- 同梱ファイルは `Wanted`（`app/src/lib/plugins/core.ts`・`host.svelte.ts`）として読む。`sig` は `main.js` の sha256 で、アプリを更新すると読み直す。デバイスごとのオン・オフの対象にしない
- 「ファイル」の入口は、Fixplor のコマンド（`plugin-nav:fixplor:files`）と全画面の view（`layout: 'full'`）だけ。読めなければ、項目は出ない（内蔵のフォールバックは無い。内蔵のエクスプローラーは API 20 で削除した）。本文のファイルリンクの開き方は、プラグインの `registerLinkOpener` が引き受ける

## プラグイン側の作り方

実例は、Fixplor リポジトリの `plugins/fixplor/`（その README）。

- 1 プラグイン = 1 ビルド。出力は `manifest.json`・`main.js`（ES モジュール 1 ファイル。コード分割なし）・`styles.css`・`icon.svg`
- Svelte の実行環境と共有の部品は、すべて `main.js` の中に入れる。本体とは共有しない。本体との間は `disnans`（plugin API）だけ
- scoped CSS は `styles.css` に出す。`cssHash` にプラグインごとの接頭辞を付け、本体や他のプラグインのクラスとぶつけない（Fixplor は `fxp-`）。色・大きさは、本体の CSS 変数と共通クラスを使う
- 画面は、`registerView` の `onOpen(containerEl)` で mount し、`onClose` で unmount する
- 検査は、プラグインのリポジトリ側にある。Fixplor は、`npm run check:plugin`（ソースの import と、作った `main.js`）と、`check:host`（本物のホストと画面で動かす）。Disnans の側には、ビルド後の `main.js` の import を調べる検査は無い

## 版の上げ方

- `app/core-plugins.lock.json` は、手で書かず `npm run core:bump`（確認だけは `core:check`。`app/scripts/bump-core-plugins.mjs`）で更新する。選ぶのは、同じタグの接頭辞のリリースのうち、下書き・プレリリースでなく、`manifest.minApiVersion` が本体の API 以下で、いちばん高い semver。SHA256SUMS と照合してから書く
- 取得（`fetch-core-plugins.mjs`）は、sha256・SHA256SUMS・manifest が lock と違えば失敗する（何も置かない・キャッシュに書かない）。キャッシュがそろって一致していれば、取りに行かない
- 試験は `npm run test:scripts`（`fetch-core-plugins.test.mjs`・`bump-core-plugins.test.mjs`。仮の API と仮の配布で、互換・飛ばし・下書き・照合の失敗・ページ送りを見る）

## まだ決めていないこと

- サードパーティの権限を、利用者が確認する仕組み
- `disnans` のホスト実装（`app/src/lib/plugins/` と `transport/`）を、別パッケージ（`@disnans/runtime`）に分けるか。分ければ、別アプリの殻が同じバンドルを載せられる
- 別の apk に分けること。Tauri の Android が複数の WebView に対応していないので、していない（2026-10 時点で、issue #11528・#15857 と PR #16262 は未解決）
