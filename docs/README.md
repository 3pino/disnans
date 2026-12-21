# ドキュメントの目次

文書を足したら、ここに載せてください（書き方は [CONTRIBUTING.md](../CONTRIBUTING.md#ドキュメント)）。

## 利用者・管理者

- [README.md](../README.md): インストール・サーバーの案内・共有フォルダの接続
- [pino-works-server](https://github.com/3pino/pino-works-server): サーバー（Disnans は `crates/disnans`。環境変数・本番・障害の切り分け・バックアップ・自動更新）
- [crates/cli/README.md](../crates/cli/README.md): CLI と TUI の使い方

## 開発者

- [CONTRIBUTING.md](../CONTRIBUTING.md): 開発環境・テスト・リリース・文書の書き方

## 確定した設計（`development/design/`）

- [design/architecture.md](../development/design/architecture.md): クライアントの分担・共通表示データ・見た目の取り込み
- [design/settings-storage.md](../development/design/settings-storage.md): 設定の保存先
- [design/android-call.md](../development/design/android-call.md): Android の通話の所有者・プロセス終了からの復帰・試験の範囲
- [design/call-screen.md](../development/design/call-screen.md): 標準の画面共有・通話との所有関係・旧プラグインからの移行
- [design/file-download.md](../development/design/file-download.md): ファイルの保存（ダウンロード）の経路・保存先・開く操作
- [design/tui.md](../development/design/tui.md): TUI の部品・色の対応
- [design/ui-tree.md](../development/design/ui-tree.md): 設定画面とナビバーの、GUI と TUI の共通の木
- [crates/client-core/README.md](../crates/client-core/README.md): クレートの境界
- [app/src/components/ui/README.md](../app/src/components/ui/README.md): UI 部品（共有パッケージ @3pino/ui-kit-web）への案内

## API（契約）

- [api/rest.md](api/rest.md): 認証・エラー・REST
- [api/shared-folder.md](api/shared-folder.md): 共有フォルダ（REST と WebDAV）
- [api/websocket.md](api/websocket.md): WebSocket
- [packages/plugin-sdk/README.md](../packages/plugin-sdk/README.md): プラグインの型定義と TypeScript の書き方

## プラグイン・テーマを作る人

- [plugins/README.md](plugins/README.md): プラグインの作り方（5分で動かす）
- [plugins/basics.md](plugins/basics.md): manifest・main.js・ライフサイクル・ホスト API の一覧
- [plugins/commands.md](plugins/commands.md): コマンド・＋メニュー・メッセージの操作
- [plugins/views.md](plugins/views.md): view・カード・セッション・エラー
- [plugins/runtime.md](plugins/runtime.md): 一時的なイベント・ステータス欄・バックグラウンド・通知・設定タブ・共有フォルダ・保存
- [plugins/call.md](plugins/call.md): 通話の拡張 API
- [plugins/styles.md](plugins/styles.md): 見た目（CSS）・TypeScript
- [plugins/distribution.md](plugins/distribution.md): 配布・更新・削除・互換・API を追加した版・注意点
- [plugins/ui.md](plugins/ui.md): `disnans.ui` とアイコン
- [themes.md](themes.md): テーマの作り方

## 設計案・保留（`development/proposals/`）

冒頭に「状態」を書く。

- [proposals/core-plugins.md](../development/proposals/core-plugins.md): コアプラグイン（エクスプローラーのプラグイン化）
- [proposals/tui-plugins.md](../development/proposals/tui-plugins.md): TUI でプラグインを動かす案（JS エンジンの調査）
- [proposals/wysiwyg-composer.md](../development/proposals/wysiwyg-composer.md): 入力欄の WYSIWYG（送った本文と同じ見た目で書く。作った。実機の確認が残る）
- [proposals/ideas.md](../development/proposals/ideas.md): 取り下げた・保留した検討

## テスト用データの説明

- [crates/client-core/tests/fixtures/view/README.md](../crates/client-core/tests/fixtures/view/README.md): 表示データの固定値
- [crates/client-core/tests/fixtures/suggest/README.md](../crates/client-core/tests/fixtures/suggest/README.md): 補完の規則の固定値
