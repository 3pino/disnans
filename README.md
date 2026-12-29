# Disnans

最終更新: v0.2.104

Discord 代替の SNS

- Tailscale の中でのみ動きます。インターネットには公開しません。ログインも Tailscale のアカウントで自動的に行われます。
- サーバーは個人の PC で動かします。
- 対応: Android / Windows / Linux

## インストール（参加する人）

### 1. Pinohub をサーバーに接続する

1. サーバーの管理者から届く Tailscale の「ノード共有」の招待を受け入れる
2. [Pinohub](https://github.com/3pino/pinohub)（v0.3.16 以降）をインストールする
3. Pinohub の初期設定で tailnet にログインし、管理者から教わったサーバーのアドレス（例: `http://100.x.y.z:8100`）を指定する

### 2. アプリを入れる

[最新のリリース](https://github.com/3pino/disnans/releases/latest)から、デバイスに合ったファイルをダウンロードします。

| デバイス | ファイル | 入れ方 |
|---|---|---|
| Android | `disnans_*_android-arm64.apk` | ダウンロードした APK を開く。「この提供元のアプリを許可」の確認が出たら許可する |
| Windows | `disnans_*_x64-setup.exe` | 実行してインストールする。「Windows によって PC が保護されました」と出たら「詳細情報」→「実行」 |
| Linux（Ubuntu / Debian） | `disnans_*_amd64.deb` | `sudo apt install ./disnans_*_amd64.deb` |

Windows の `.exe` と Linux の `.deb` を入れると、CLI・TUI の `disnans` も使えるようになります。

Linux で動画を再生できない場合は、`sudo apt install gstreamer1.0-libav` を試してください。

- Windows: インストール時にユーザーの PATH へ入れます。新しく開いたターミナルで `disnans` と打てます。
- Linux（`.deb`）: `/usr/bin/disnans` に入ります。

### 3. アプリを開く

Disnans は、Pinohub のサーバーに接続します。Disnans にアドレスの設定はありません。Pinohub のサーバーを変えると、Disnans は下書きを保存して読み込み直します。

デバイスの名前は、tailnet の名前です（Pinohub v0.3.20 以降）。

接続できない場合は、原因と経路を画面に表示します。使用中に切れた場合は、15 秒後に通知を 1 回表示し、入力欄にアイコンを出します。アイコンを押すと、「設定」→「接続」が開きます。

### 通知

- 「設定」→「サンプル通知を送信」で、通知が届くか確認できます。
- メインチャットに投稿されると、投稿者以外の全員に通知が届きます。「サイレント送信」（送信ボタンを上へなぞって送る）では通知しません。
- Android の通知は Pinohub が受け取ります。
- Linux のトレイ: システムトレイのアイコンに `libayatana-appindicator3-1` が要ります（`.deb` は依存として入れます。GNOME ではトレイを出す拡張機能「AppIndicator and KStatusNotifierItem Support」も要ります）。

### 通話

画面の上部に通話のバーが出て、「＋」メニューの「通話に参加」や `/vc-join` で参加します。参加者を長押し（PC は右クリック）すると、その人を通話から外せます。設定は「設定」→「通話」にあります。

- **Linux**: `gstreamer1.0-plugins-bad`、`gstreamer1.0-pulseaudio`（PipeWire の環境なら `gstreamer1.0-pipewire` も）が要ります（`.deb` は推奨パッケージとして入れます）。画面共有には `gstreamer1.0-plugins-good` も要ります（`.deb` は依存として入れます）。
- **Linux の既知の問題（未解決）**: 通話中、自分のマイクの音が遅れることがあります。アプリは既定で環境変数 `PIPEWIRE_LATENCY=256/48000` を設定します。すでに設定されていればその値を優先します（既定の値を変えたいときは、起動する前にこの変数を指定してください）。

### 不具合を報告する（診断ログ）

不具合が起きたら、そのあとで「設定」→「アプリについて」→「診断ログ」を開き、「作成」を押してから「サーバーに送信」を押してください。送れないときは、「保存」（Android は「共有」）か「コピー」で取り出して、開発者に送ってください。

- 診断ログにメッセージの本文は含みません。サーバーのアドレスとユーザー名は含みます。
- 送った診断ログは、サーバーに 30 日残ります。

### Linux の診断ログ

通話のフリーズなどを調べるときは、先にトレイの「終了」でアプリを完全に終了し、リポジトリで次を実行します。

```sh
scripts/log-linux.sh                             # deb で入れた disnans-app
```

GTK・GStreamer・Rust のログを `~/.3pino-works/disnans/app/logs/` に保存して起動します（保存先は起動時に表示）。ターミナルを閉じても記録は続き、ファイルはその利用者のみが読める権限で作ります。JavaScript の Console はこのログに保存されません。普段の起動設定は変わりません。

`DISNANS_LOG_DIR` で保存先、`GST_DEBUG` で詳細度（既定は `3`）を指定できます。ログは自動で削除しないので、不要なものは手動で整理してください。共有前にマシン名・パスなどの個人情報を確認してください。

## 保存場所

PC では、下書き・ログを `~/.3pino-works/disnans/` に保存します。Windows では `%USERPROFILE%\.3pino-works\disnans\` です。

## サーバーを動かす（管理者）

サーバーは [3pino Works Server](https://github.com/3pino/pino-works-server)（3pino のアプリの共通のサーバー）です。Disnans はその `/disnans` の下にあります。動かし方・環境変数・自動更新は、そちらの README を見てください。Disnans 固有の設定・バックアップ・障害の切り分けは [Disnans の部分の説明](https://github.com/3pino/pino-works-server/blob/master/crates/disnans/README.md)。

- 友達を招待するには、Tailscale の管理画面でサーバー機を[ノード共有](https://tailscale.com/kb/1084/sharing)します。友達は自分の無料アカウントのままで接続できます

  1. 管理画面（login.tailscale.com）の Machines で、server の「…」メニューから Share… を選びます。
  2. 招待リンクを作るか、友だちのメールアドレスに送ります。
  3. 友だちは自分の Tailscale アカウントで招待を受けます。その人がそのアカウントでログインしているデバイスなら、どれからでも サーバーPC が見えるようになります。
  4. 友だちにサーバーのアドレス（例: `http://100.x.y.z:8100`）を伝えます。友だちは、そのアドレスを Pinohub に指定します。サーバーは Tailscale のアカウントで相手を見分けるので、共有で入った人も今までどおりログインできます。
  5. Access Controls の設定を書き換えます。
    ```jsonc
    {
      "hosts": {
        "server": "100.x.x.x"
      },
      "acls": [
        // 自分（tailnet のメンバー）はこれまでどおり全部
        { "action": "accept", "src": ["autogroup:member"], "dst": ["*:*"] },

        // 共有で入った人は、サーバーの 8100 のみ（移行の間は、前の 8080 も）
        { "action": "accept", "src": ["autogroup:shared"], "dst": ["server:8100", "server:8080"] }
      ]
    }
    ```

## ファイル

アプリの「ファイル」の画面は、同梱のプラグイン（[Fixplor](https://github.com/3pino/fixplor)）です。「設定」→「ナビゲーションバー」で追加するか、コマンドパレットからも開けます。

## 共有フォルダ（ファイラーから開く）

添付ファイルと共有フォルダは、エクスプローラーやファイルマネージャーからネットワークドライブとしても開けます（WebDAV）。アドレスはサーバーの管理者に確認してください。形式は次のとおりです。設定の詳細・認証・制限は [サーバーの説明](https://github.com/3pino/pino-works-server/blob/master/crates/disnans/README.md#共有フォルダwebdav) を参照してください。

- Windows: `\\<サーバーの Tailscale 名>@SSL@<ポート>\dav`
- Linux: `davs://<サーバーの Tailscale 名>:<ポート>/dav`

共有フォルダのルール:

- 一番上（ルート）に新しく作れるのは**フォルダのみ**です。ファイルは、メッセージに添付して送ります（`attachments/` に入ります）。`attachments` と `.trash` は、ルート直下のフォルダの名前に使えません。
- 添付の名前に `[` `]` `|` は使えません（アップロードが断られます）。同じ名前は `name (2).ext` になります。
- 本文の `![[名前]]`（`/` なし）は、`attachments/名前` として読まれます。

## 開発

開発・テスト・リリースの手順は [CONTRIBUTING.md](CONTRIBUTING.md)、文書の一覧は [docs/README.md](docs/README.md) にあります。

## ライセンス

MIT


