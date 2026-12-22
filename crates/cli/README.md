# Disnans CLI

最終更新: v0.2.96

`disnans` は Linux / Windows 向けの CLI/TUI クライアント。コマンドは下の「現在使えるコマンド」にあります。Windows インストーラと Linux `.deb` に同梱しています（AppImage は PATH への登録を行いません）。共通部品の境界は [`crates/client-core/README.md`](../client-core/README.md)を参照してください。

## 現在使えるコマンド

```sh
disnans --help
disnans --version
disnans config set-server 100.x.y.z:8100/disnans
disnans config show
disnans config show --json
disnans me
disnans me --json
disnans messages --limit 50
disnans messages --before <メッセージID> --json
disnans send '今から行きます'
printf '%s\n' '複数行の投稿' | disnans send --stdin --json
disnans watch --json
disnans tui
disnans update --check
disnans update
```

- `--server <URL>` は通信するコマンドで一時的に接続先を上書きし、共通設定ファイルを**読み書きしません**。接続先が未設定のとき、`--server` なしの通信コマンドは明示的に失敗します。`config show` は保存済みの値を表示します。
- `--dev-user <ログイン名>` は **PINO_DEV=1 の開発サーバー用**。保存しません。本番サーバーの認証は Tailscale の接続元 IP による whois です。
- `messages` はメインチャットを古い順に返し、既定50件、最大200件。`--before` はそのメッセージ ID より古い履歴を読みます。人間向け表示の日時はローカルのタイムゾーンの `2026-10-13 12:34:56` 形式です（タイムゾーンを取得できないときは UTC とし、末尾に `Z` を付けます）。メンバー一覧の表示名を使います。ユーザー一覧にない投稿者は ID を表示します。JSON には `disnans-shared` の `Message[]` をそのまま出します。
- `--json` は1呼び出しで1つの JSON 値を標準出力に出します。診断は標準エラーに分離します。人間向け出力は本文等の制御文字を安全に表示します。JSON でも制御文字はエスケープしますが、読み直したデータは元の値です。
- Windows/Linux のデスクトップ GUI は同じ接続先・下書きファイルを使用します。CLI の `config set-server` は GUI の次回起動で反映され、起動中はフォーカス復帰時に変更を通知します。入力を保存できない間は再読み込みせず、確認なしに接続先を切り替えません。ブラウザー開発版・Android の保存は従来の localStorage のままです。
- `send [TEXT | --stdin] [--attach FILE]... [--silent] [--reply-to MESSAGE_ID] [--json]`: メインチャットにのみ投稿する。本文を TEXT 引数で渡すと、プロセス一覧やシェル履歴に残ります。**機密や長文・複数行は `--stdin` を使ってください。** `--stdin` を明示したときのみ EOF まで読み（TEXT との併用・ターミナル入力・不正な UTF-8・空本文・10000文字超は 2）、末尾の改行1個のみ除いて内部改行は保持する。`--attach` は先にファイルをアップロードし（失敗は投稿前なので安全に再実行でき、REST の失敗として 1/3）、投稿に添付します（TEXT 省略可。サーバーが本文の末尾に `![[…]]` を足します）。成功時は確認済みの `message.id` を標準出力へ（`--json` は `{"client_id","message_id"}`）、標準エラーは空。サーバーが保存前に拒否したと分かる場合は 1。接続・TLS・DNS・接続待ちの失敗は 3。**送信後に結果が分からない場合（確認前の切断・タイムアウト・保存前後を判別できないサーバーエラー・Ctrl-C）は 4**で、`client_id` を表示し（Ctrl-C で中断した場合も同様）、**自動再送しません**。`disnans messages` で確認してから再実行してください。
- `files ls [PATH] [--json]` / `files get <PATH> [DEST|-] [--force]` / `files put <LOCAL> [PATH] [--force] [--json]` / `files rm <PATH> [-r] [--json]` / `files mv|cp <FROM> <TO> [--force] [--json]` / `files mkdir <PATH> [--json]`: 共有フォルダ（`/api/shared`、全員で共有）の操作。パスは共有フォルダからの相対（`docs/a.txt`、区切りは `/`。`..` は 2）。
  - `get` / `put` は少しずつ流すので、大きなファイルでもメモリに全部は載せません。`get` は `DEST` 省略でカレントに同名、フォルダならその中、`-` なら標準出力（本文のみを書き、メッセージは stderr）。取得中は `.disnans-part` に書き、終わってから差し替えます。既存のローカルファイルは `--force` なしだと 2。
  - `put` の `PATH` 省略・末尾 `/`・既存フォルダなら、その中に同じ名前で置きます。既存のファイルは**既定で拒否（2）**、`--force` で上書き（送る前に確かめるので、同時に別の人が作った場合は上書きされ得ます）。送信が途切れたときの再送はしません。
  - `rm` はフォルダだと `-r` 必須（無ければ 2。直下そのものは消せません）。`mv` / `cp` の `TO` は新しいパスそのもの（フォルダの中へは入りません）。同名のファイルがあれば既定で拒否（終了 1、`exists`）、`--force` で上書き（フォルダへの上書きは常にサーバーが拒否）。`attachments/` は読み取り専用（サーバーが拒否）。
  - 終了コード: 事前の検査（引数・`..`・ローカルのファイル・上書き/`-r` の確認・フォルダの `get`）は 2、サーバーの拒否（`not_found` / `forbidden` / `exists` など）は 1、接続失敗は 3。

- `plugin publish <ID> | --dir <PATH> [--private | --public] [--dry-run] [--json]` / `plugin list [--json]` / `plugin remove <ID> [--json]` / `plugin devdir [PATH | --clear] [--json]`: プラグイン・テーマの配布・一覧・削除（`POST/GET/DELETE /api/plugins`）と、開発用フォルダの表示・設定。
  - **開発用フォルダ**は GUI の設定と同一で、このマシンの GUI（Tauri）のデバイス設定 `pluginsDevDir`（`/api/me/devices/{id}/prefs`）のみが出どころです（オプション・環境変数はありません）。`plugin devdir` は今の値を表示（未設定は終了 0 で「未設定」、`--json` は `{"dir":null|"…"}`）、`plugin devdir <PATH>` は絶対パスにして保存（フォルダが無ければ 2）、`--clear` で未設定に戻します。書き込みは GET → `pluginsDevDir` のみ変えて PUT で、ほかのキーは保ちます。GUI のデバイス ID が無いときは書き込みの時にのみ作り、GUI と同じようにデバイスを登録（名前は OS 名）します。読み取り（`list`・`publish`・`devdir` 表示）では作りません。
  - **GUI への反映**: GUI は起動中に設定を自動では読み直しません（起動時と設定画面を開いたときにサーバーから読みます）。CLI で変えたら、GUI の設定画面を開き直すか GUI を再起動してください。
  - `publish <ID>` は開発用フォルダ（サブフォルダ 1 つ = 1 プラグイン）の中から、**フォルダ名ではなく manifest.json の `id`** で探して配布します（見つからない・重複・開発用フォルダ未設定は終了 2）。パスで送るなら `--dir <PATH>`。
  - `list` の列は id・version・type・出どころ（`dev` / `public` / `private`）・name で、同じ id が開発中と配布済みの両方にあれば両方の行を出します（`--json` は `source` を持つ配列）。開発用フォルダが未設定なら配布済みのみを出し、stderr に注記します。
  - `publish` は `manifest.json`・`main.js`・`styles.css`・`theme.css`・`icon.svg` のうち存在するものを送り、送る前に manifest の `id` / `version` を結果に含めます（`--dry-run` なら送らず表示のみ）。範囲は `--private` / `--public` で指定し、**省略すると既存の公開状態を保ちます**（まだ無ければ public）。manifest 不備・必須ファイルなし・合計 5 MB 超は接続前に 2、サーバーの拒否（`409 plugin_id_taken` など）は 1、接続失敗は 3、送信後に結果が分からない場合は 4（自動再送しません。`plugin list` で確認）。開発用フォルダの走査は client-core の `dev_plugins` を GUI と共有しています。
- `search <QUERY>... [--limit N] [--before MESSAGE_ID] [--json]`: メインチャットの本文を全文検索（新しい順。空白で区切った語をすべて含むもの、大文字小文字は区別しない、削除済みは出ない）。`--before` に前回の最後の ID を渡すと続きが読めます。空の語・200 文字超は接続前に 2、一致なしは成功（`--json` は `[]`）。
- `react <MESSAGE_ID> <EMOJI> [--json]` / `unreact <MESSAGE_ID> <EMOJI>`: 自分のリアクションを付ける・外す。サーバーが同じ状態を `reaction.updated` で知らせたら成功（人間向けは「👍 を追加しました」、`--json` は `{"message_id","emoji","reaction":"added|removed"}`）。サーバーの拒否（メッセージなし・絵文字不正）は 1、接続失敗は 3、確認が取れない場合（切断・タイムアウト・Ctrl-C）は **4 で、自動再送しません**（リアクションは同じ状態にするのみなので、確認してから再実行しても害はありません）。
- `watch [--json]`: メインチャットの `message.created` / `message.updated` / `message.deleted` のみを標準出力へ1イベント1行で出す（`--json` は NDJSON: `{"type":…,"generation":N,…}`）。`stream.connected` / `stream.gap` は接続の区切りで、**切断中のイベントや過去分は復元しません**。`stream.gap` は切断の通知で、**次の `stream.connected`（世代 2 以降）までのイベントは失われうる**ため、`disnans messages` での再取得は **`stream.connected`（世代 2 以降）の後**に行ってください（購読は再取得前に再開済みなので、重複は `id` で取り除けます）。`reason` が `lagged` の `stream.gap` は購読が生きたまま取りこぼした場合で、すぐ再取得できます。人向け表示では区切りを標準エラーへ出します。最初の接続失敗は再試行せず 3（認証拒否などは 1）、一度成功した後は自動で再接続し続けますが、再接続時に認証拒否（HTTP 401/403）になると標準エラーに理由を出して 1 で終了します。Ctrl-C で接続を閉じて 130、標準出力が閉じられたら 0。`watch` は既読にしません。人向け表示の投稿者は ID です。
- 終了コード: `0` 成功、`1` サーバー/保存/応答のエラー、`2` 引数・本文・接続先未設定、`3` 接続/タイムアウト、`4` 送信後の成否不明、`130` 中断（`watch` と送信前のみ）。
- `tui`: メインチャットを読んで送るターミナル画面。ターミナル（TTY）でのみ起動し、パイプ・リダイレクトでは 2 で終了します。上から状態バー（接続中／接続済み／切断・再接続中／接続失敗）・履歴（古い順、最新に追従。PgUp/PgDn・Alt+↑↓・Ctrl+Home/End で移動し、先頭近くで古い履歴を読み足す）・複数行の入力欄・キー案内です。
  - **送信/改行**はサーバーの Enter キー設定（`/api/me/prefs` の `enterKeys`、GUI と共通。既定は Enter/Shift+Enter が改行、Ctrl+Enter/Alt+Enter が送信）に従います。設定の取得を待たずに起動し、取得できなければ既定を使います。ターミナルが Shift/Ctrl+Enter を区別できない場合に備え、**Ctrl+S（送信）・Ctrl+J（改行）は常に使えます**。入力欄の下の案内は、そのターミナルで実際に使えるキーのみを載せます。
  - **終了**は Ctrl+Q または Ctrl+C（SIGTERM/SIGHUP も同様にターミナルを復元して終了）。入力中の本文は確認なしで下書きとして保存します。Ctrl+R で履歴を再取得します。
  - **下書き**はユーザーごとに GUI と共通のファイルへ約 0.5 秒ごとに保存し、送信確定で消します（GUI と同時に編集した場合は後勝ち）。壊れた下書きは警告のみで、入力と送信は妨げません。
  - **送信結果が不明**（確認前の切断・タイムアウトなど）のときは**自動で再送せず**、入力を残して `client_id` を表示します。再度送信キーを押すと、前回が実は成功していて二重投稿になりうる旨の確認を出し、もう一度押すと新しい `client_id` で送ります。後から同じ `client_id` の投稿が届けば確定扱いにします。サーバーが拒否した場合・未送信の場合も入力は残ります。
  - 切断中は「切断・再接続中」を表示し、再接続（世代 2 以降）後と `lagged` では履歴を再取得して重複を ID で除きます。再接続できない（認証拒否など）場合は理由を表示し、終了のみ可能です。
  - サーバー由来の文字列は制御文字・双方向制御・ゼロ幅文字を `\u{…}` に変えて表示します。マウスは使いません。時刻はローカルのタイムゾーンで表示します（取得できなければ UTC で `Z` 付き）。
  - 既読の更新と添付はしません。返信（`p`）とリアクション（`r`）はできます。
- `update [--check]`: GitHub Releases の最新版（GUI のアップデートと同じ `latest.json`）と比べ、新しければ更新します。`--check` は確認のみです。Linux の `.deb`（`/usr/bin/disnans`）は同じリリースの `.deb` を取得して `apt-get install` します（root でなければ `sudo` を経由するのでパスワードを聞かれることがあります）。Windows は `latest.json` のインストーラを取得して起動し、待たずに終わります。AppImage・ソースからのビルドなどは自動更新せず案内のみ出します。**取得物の署名（minisign）は検証しません**（HTTPS と GitHub のリリースを信頼します）。接続・タイムアウトの失敗は 3、それ以外のエラーは 1 または 2 です。
- `tui` の操作: `Esc` でメッセージ選択（↑↓ / `j` `k`）、選択中に `←→` / `h` `l` でそのメッセージの画像（添付サムネイル・本文の埋め込み。横一列で、はみ出しは `‹ ›` と枚数で示す）を 1 枚ずつ横へ送り、`r` で絵文字を入力してリアクションを付け外し（`1`〜`5` は 👍🎉😂😮🙏 の付け外し）、`p` / Enter で返信（入力欄の上に返信先が出て、`Esc` で取消）、`Alt+S` で通知なし送信。本文は Markdown（強調・コード・引用・リスト・リンク・フェンス）をターミナルの装飾で表示します。キーとコマンド ID の対応は `src/tui/commands.rs` にあります。
- TUI から添付付きで投稿することはできません。添付付きの投稿は `send --attach FILE` を使います。

## 開発者 CLI（`disnans dev`）

起動中のデスクトップ版（Windows・Linux）を、このデバイスのターミナルから操作します。サーバーの接続先の設定は使いません（`--server` と `--dev-user` は無視します）。

> **注意**: オンの間は、このデバイスであなたが実行する他のプログラムが、Disnans を自由に操作し、内容を読めます。`dev eval` は任意の JavaScript を実行するので、メッセージの送信や、保存しているトークンなどの読み取りもできます。使うときのみオンにしてください。

### 有効にする

既定はオフで、状態は保存しません（アプリを終了するとオフに戻ります）。オフの間はソケットも名前付きパイプも作りません。次のいずれかでオンにします。

- アプリの「設定 → アプリ → 開発者 CLI」をオンにする（OS の確認ダイアログで「有効にする」を選びます）
- トレイメニューの「開発者 CLI」にチェックを付ける（同じ確認ダイアログが出ます）
- 環境変数 `DISNANS_DEV_CLI=1`（または `true`）を指定してアプリを起動する（確認は出ません）

オンの間は、ウィンドウの題が「Disnans [DEV]」になり、ナビゲーションバーの隅に `DEV` を表示します。

### スクリーンショット

```sh
disnans dev screenshot                  # カレントディレクトリに disnans-20260101-120000.png
disnans dev screenshot shot.png --json  # {"bytes":…,"height":800,"path":"…","width":1200}
```

Disnans の WebView のみを PNG にします。デスクトップや他のアプリは写りません。ウィンドウが非表示（トレイに格納中）または最小化のときは失敗します。

### スマートフォンの表示

```sh
disnans dev mobile           # off (1200x800)
disnans dev mobile on        # on (390x844)
disnans dev mobile off --json
```

`on` はウィンドウを 390x844（画面が低い場合は低くします）にして、狭い画面の配置と、タッチ操作向け（ホバーなし）の見た目にします。`off` で元の大きさ・位置・最大化に戻します。アプリの終了時にも戻すので、次の起動には残りません。設定は変えません。

Android の実機の再現ではありません。次のものは再現しません: システムバーと安全領域の余白、本体の戻るボタン、振動、APK の更新、Android の共有シート、Android の通話の仕組み、画面キーボード（IME）、複数の指のジェスチャー。

### DOM の読み取り

```sh
disnans dev dom '.message'                        # 最初の要素の outerHTML
disnans dev dom '.message .author' --all --text   # 一致するすべてのテキスト
disnans dev dom '#settings' --inner --max-depth 2
disnans dev dom 'a[href="x=y"]' --attr href
disnans dev dom html --css --accent               # 計算後の CSS の値
disnans dev dom '.message' --count --json
```

| 指定 | 内容 | 既定 |
|---|---|---|
| `SELECTOR` | CSS セレクター（必須） | |
| `--all` | 一致するすべての要素（`--limit` まで） | 最初の要素のみ |
| `--text` / `--inner` / `--attr NAME` / `--css PROP` / `--count` | 読むもの（いずれか 1 つ） | outerHTML |
| `--max-depth N` | 子孫をたどる深さ（0〜128。outerHTML と `--inner`） | 上限なし |
| `--max-bytes N` | 出力の合計の上限（1〜2097152 バイト） | 131072 |
| `--limit N` | `--all` の要素数の上限（1〜200） | 20 |

省略した部分があるときは、変更に使う指定を標準エラーに出します。`--count` は一致がなくても `0` を出して成功し、他は失敗します。`--json` は次の形です（属性がない要素は `"present":false,"value":null`）。

```json
{"selector":".message","total":3,"returned":1,"truncated":false,"truncated_bytes":false,"truncated_depth":false,"matches":[{"present":true,"value":"<div class=\"message\">…</div>"}]}
```

`dom` の出力では、パスワード欄などの値、秘密情報らしい属性、URL の認証情報とトークン、Bearer トークンと JWT を `[REDACTED]` にし、`<script>` の中身（と、直接指定していない `<style>` の中身）は出しません。名前と形式による判定のため、本文に書かれたパスワードなどは残ります。**画面のメッセージ本文や名前はそのまま含まれます。** この伏せ字は `eval` には適用しません。

### JavaScript の実行

```sh
disnans dev eval 'document.title'                      # Disnans
disnans dev eval 'await Promise.resolve(42)' --json    # {"type":"number","json_serializable":true,"value":42,"display":"42","truncated":false}
disnans dev eval 'const n = 2; return n * 3;'          # 6
echo 'document.querySelectorAll(".message").length' | disnans dev eval -
disnans dev eval 'fetchSomething()' --timeout-ms 20000
```

式はその値が結果になります。複数の文は `return` で値を返します。Promise は完了を待ちます（`--timeout-ms` は 100〜30000、既定 5000）。JSON にできない値（`undefined`・`123n`・関数・要素・`Map`・循環参照など）は、説明の文字列（`--json` の `display`）になります。大きい値は省略します。例外はメッセージとスタックを標準エラーに出して失敗します。間に合わなかったコードは、アプリ内では実行が続くことがあります。

### 通信と終了コード

通信はこのデバイス内のみです（Linux は自分のみが使える Unix ドメインソケット、Windows は自分と OS のみが開ける名前付きパイプ。TCP ポートは使いません）。SSH 経由など、アプリと `XDG_RUNTIME_DIR` が異なる環境からは接続できないことがあります。

終了コード: `0` 成功、`1` 失敗（一致なし・非表示・最小化・撮影の失敗・コードの例外など）、`2` 引数や CSS セレクターの誤り、`3` アプリが起動していない・開発者 CLI がオフ・応答がない・混雑中。

## 開発と検証

ワークスペースのルートで `cargo test -p disnans-cli`、`cargo clippy -p disnans-cli --all-targets -- -D warnings`。実際の読み取りは、Tailscale 接続または開発モードの**一時データディレクトリ**を使うサーバーで検証してください。リポジトリの本番データと思われる `data/` は使いません。

## テスト・診断用の環境変数

`DISNANS_CLI_ACK_TIMEOUT_MS`（1〜60000 の整数、ミリ秒。既定 15000）は `send` の確認待ちの時間を変える**テスト・診断用**の設定です。範囲外・数値以外は終了コード 2 になります。通常の利用では設定しないでください。

## TUI の検索

`Ctrl+F`（選択モードでは `/` も）で検索を開きます。語を入力して Enter → 結果（1 件 1 行、新しい順）を `↑↓` / `j` `k` で選び、Enter でそのメッセージを選択モードで開きます。`n`（または最後の結果で `↓`）でさらに古い結果を読みます。`Esc` は 1 段戻る（結果 → 語の編集 → 閉じる）。履歴にまだ読み込んでいない古い結果は、Enter（または `d` / `→`）で本文を読み取り専用の詳細として表示します（履歴には混ぜません。`↑↓` でスクロール、`Esc` / `←` で結果へ戻る）。

## tmux の中で

- **画像**: tmux 3.3 以降で `allow-passthrough on`（または `all`）のときのみ、外側のターミナル（WezTerm / iTerm2 / Kitty / Ghostty。環境変数 `WEZTERM_PANE`・`KITTY_WINDOW_ID`・`ITERM_SESSION_ID` などで判定）の画像表示を、tmux のパススルーで包んで使います。許可が無い・tmux が答えない・外側が分からない・tmux の入れ子（外側のターミナル名が `tmux`/`screen`）のときは出さず、これまでどおり文字のみです。**tmux の設定は読むのみで、変更しません**（`set -g allow-passthrough on` は利用者が `.tmux.conf` に書いてください）。判定を飛ばして強制するには `DISNANS_TUI_IMAGES=kitty|iterm2`、止めるには `off`。GNU screen の中では出しません。
- **色**: 今つながっている tmux クライアントの機能（`client_termfeatures`）に `RGB` があるとき（答えが無い古い tmux のみ `terminal-features` / `terminal-overrides` から推測。`COLORTERM=truecolor` でも）は RGB のまま、そうでなければ 256 色の番号に寄せて出します。tmux の外では従来どおり RGB です。

## 添付の表示

添付は本文のリンク（`![[attachments/名前]]` など）が真実です。本文にリンクが出ている添付は、`messages` / `search` / `tui` で `[添付: 名前]` を重ねて出しません（TUI の画像は本文の埋め込みとして表示）。本文にリンクの無い添付（削除済みの印を含む）のみ `[添付: …]` で出します。返信先の要約に残る `![[…]]` は `[添付: 名前]` に整えます。`--json` は `Message` そのままです（変更なし）。

## TUI の操作部品（モーダル・マウス）

- 選択モードの `m` でメッセージの操作メニュー。`r` の絵文字入力、結果不明の再送の確認（既定は「やめる」）もモーダルです。モーダルは重ねられ、最上位のみが操作を受けます（`↑↓`/`Tab` 移動、`Enter` 決定、`Esc` 閉じる）。モーダル中は履歴の画像を出しません。
- マウス: ホイールで履歴のスクロール（モーダル中は項目の移動）、左クリックでモーダルの項目・ボタン・送信ボタン・入力欄のフォーカス、モーダルの外のクリックは取消。ターミナル側の範囲選択は Shift を押しながらになります。使いたくないときは `DISNANS_TUI_MOUSE=off`。
- キーとコマンドの対応は `tui/commands.rs` の `Bindings`（データ表。デバイスの設定 `tuiKeys` で差し替えられます）。

## TUI の補完と設定画面

- 入力欄の補完（フォーカスは入力欄のまま）: `@` でメンバー（表示名・ログイン名。送るとき `<@ID>` に直す）、`:` + 2 文字以上で絵文字（GUI と同じ名前表）、先頭の `/` で TUI のコマンド（`/settings` `/search` `/quit`。名前のみを送ると実行し、本文としては送りません）。`↑↓` で選び、`Tab` / `Enter` で決定、`Esc` で閉じます。
- 設定画面: `/settings`（または選択モードの `m` のメニュー）。ページ・節・項目の並びと文言は GUI と共通の木（`client-core` の `view::ui`。説明は [development/design/ui-tree.md](../../development/design/ui-tree.md)）から作り、GUI のみの項目（プロフィール・通知・プラグイン・通話など）は出しません。トップは「外観（テーマ）」「操作（入力欄のキー ›・キー割り当て ›）」「接続（サーバー・デバイス ›）」「アプリ（バージョン）」で、`›` の行はサブページを開き、`Esc` / `←` で開いた行へ戻ります。ユーザー共通（`/api/me/prefs`）と、このデバイス（surface `tui`）の名前・キー割り当てを変えます。保存は「読む→1 項目のみ変える→まるごと書く」で、ほかの項目は残します。失敗しても自動では再送せず、画面の値は変えません。
- デバイス登録: 起動時、surface `tui` のデバイス ID（ローカルに保存）がサーバーの一覧に無いときのみ `OS (TUI)` の名前で登録します（既存の名前は書き換えません）。登録や読み込みに失敗しても TUI は使えます（設定画面のみ開けません）。このデバイスの削除はこの画面にはありません。
- キー割り当ては、デバイスの設定 `tuiKeys`（`{"select": {"message.select.next": ["j", "Down"]}}`）に保存します。キー名は 1 文字、`Up` `Down` `Left` `Right` `Home` `End` `PageUp` `PageDown` `Enter` `Esc` `Alt+Enter` `Ctrl+F`。空にすると既定に戻ります。

### 画面切替バー（Chat / Settings）

バーの項目と並び・表示名は、GUI のナビゲーションバーと同じユーザー共通の設定（`navBarItems`・`navBarLabels`。GUI の「設定」→「ナビゲーションバー」で変えます）に従います。TUI に画面のある項目（Chat・Settings・Search）のみを出し、通話・共有フォルダ・プラグインの項目は出しません。Chat と Settings は必ず出します。

入力欄の最下行で `↓` を押すと、下のバーの今の画面（Chat）の項目にフォーカスが移ります。`←→` で選び、`Enter`（`Space`）で切り替え、`↑` か `Esc` で入力欄に戻ります。Settings は設定画面を開きます。マウスでバーをクリックしても選べます。キーは `Bindings`（`nav` モード）に載っています。`/settings` とメッセージメニューからも開けます。`/settings` のみを入力して Enter すると、Enter の設定が「改行」でも実行します。

### 設定は全画面

設定画面は、チャットの代わりに画面全体を使います（上に見出し、下にヒントと Chat / Settings バー）。一覧は GUI に合わせて「外観 / 操作 / デバイス」の節に分け、「キー割り当て ›」でサブページに入ります。`↑↓`（`j k`）で選び、`Enter` / `Space` / クリックで変更、`Esc`（サブページでは `←` も）で一つ戻り、一覧の `Esc` かバーの Chat でチャットへ戻ります。最下行で `↓` を押すとバーへ移ります。選択肢・値の入力・メッセージメニュー・補完・確認は、従来どおりポップアップです。
