# Disnans の利用ガイド

最終更新: v0.2.96

## 利用者・管理者

- [インストールと接続](../README.md): アプリ・サーバー・共有フォルダ
- [CLI と TUI](../crates/cli/README.md): コマンドとターミナルでの操作
- [開発者 CLI](dev-cli.md): 起動中のデスクトップ版の画面取得と操作
- [3pino Works Server](https://github.com/3pino/pino-works-server): サーバーの運用とバックアップ

## プラグイン・テーマ

- [プラグインの作り方](plugins/README.md): 最初のプラグインとホスト API の目次
  - [基本](plugins/basics.md)、[コマンド](plugins/commands.md)、[view とセッション](plugins/views.md)、[通知・設定・共有フォルダ](plugins/runtime.md)
  - [通話](plugins/call.md)、[見た目](plugins/styles.md)、[配布と互換](plugins/distribution.md)、[UI 部品](plugins/ui.md)
- [プラグイン SDK](../packages/plugin-sdk/README.md): 型定義と TypeScript の書き方
- [テーマの作り方](themes.md): CSS による見た目の変更

## クライアントを作る人

- [REST](api/rest.md): 認証・エラー・HTTP API
- [共有フォルダ](api/shared-folder.md): REST と WebDAV
- [WebSocket](api/websocket.md): 接続とイベント

本体の開発手順と設計は [CONTRIBUTING.md](../CONTRIBUTING.md) を参照してください。
