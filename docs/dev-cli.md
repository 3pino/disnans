# 開発者 CLI（`disnans dev`）

最終更新: v0.2.96

Windows・Linux の起動中のデスクトップ版 Disnans を、このデバイスのターミナルから操作します。Android 版には対応しません。サーバーの接続先の設定は使いません（`--server` と `--dev-user` は無視します）。

> **注意**: オンの間は、このデバイスであなたが実行する他のプログラムが、Disnans を自由に操作し、内容を読めます。`dev eval` は任意の JavaScript を実行するので、メッセージの送信や保存しているトークンの読み取りもできます。インストール済みのプラグインが結果に影響することがあります。使うときのみオンにしてください。

## 有効にする

既定はオフで、状態は保存しません。アプリを終了するとオフに戻り、オフの間はソケットも名前付きパイプも作りません。次のいずれかでオンにします。

- 「設定 → アプリ → 開発者 CLI」をオンにして、OS の確認ダイアログで「有効にする」を選びます。
- トレイメニューの「開発者 CLI」にチェックを付け、同じダイアログで確認します。
- 開発用のデバッグビルドでは、環境変数 `DISNANS_DEV_CLI=1`（または `true`）を指定してアプリを起動できます。この方法では確認は出ません。公開版（リリースビルド）はこの変数を無視します。

オンの間は、ウィンドウのタイトルに `Disnans [DEV]`、トレイのツールチップに有効の表示、ナビゲーションバーの隅に `DEV` が表示されます。オフにすると待機中の要求を取り消しますが、始まった処理はオフにしても続くことがあります。撮影・DOM の取得・JavaScript の実行は、メインウィンドウがアプリの配信元を表示している場合に限ります。

## スクリーンショット

```sh
disnans dev screenshot                            # /作業フォルダ/disnans-20260101-120000.png
disnans dev screenshot 'path=theme preview.png' --json
```

Disnans の WebView のみを PNG に保存し、保存先のパスを表示します。デスクトップや他のアプリは写りません。`path` の相対パスは CLI を実行したフォルダが基準です。明示した保存先に既存のファイルがあれば上書きします。省略時はそのフォルダに日時入りの新しいファイルを作ります。`--json` では `path`・`width`・`height`・`bytes` を返します。ウィンドウが非表示（トレイに格納中）または最小化されていると失敗します。

## スマートフォンの表示

```sh
disnans dev mobile           # off (1200x800)
disnans dev mobile on        # on (390x844)
disnans dev mobile off --json
```

`on` はウィンドウを 390×844（画面が低い場合は高さを調整）にして、狭い画面の配置とタッチ操作向け（ホバーなし）の見た目にします。ウィンドウを表示した状態で `on` / `off` を実行してください。`off`、開発者 CLI を無効にしたとき、アプリの通常終了時に元の大きさ・位置（OS が移動を許す場合）・最大化状態を復元します。設定は変えません。引数なしは今の状態を表示します。`--json` には `enabled`（エミュレーションの状態）、`width`、`height`、`is_mobile`（幅がモバイル向けの基準以下か）が含まれます。

Android の実機の再現ではありません。システムバーと安全領域の余白、本体の戻るボタン、振動、APK の更新、Android の共有シート・通話機能、画面キーボード（IME）、複数の指のジェスチャーは再現しません。

## DOM の読み取り

```sh
disnans dev dom selector=.message                        # 最初の要素の outerHTML
disnans dev dom 'selector=.message .author' all text      # 一致した要素のテキスト
disnans dev dom selector=body inner --max-depth 2
disnans dev dom 'selector=a[href="x=y"]' attr=href        # x=y
disnans dev dom selector=html css=--accent                # 計算後の CSS の値
disnans dev dom selector=.message total                   # 例: 3
```

| 指定 | 内容 | 既定 |
|---|---|---|
| `selector=CSS` | CSS セレクター（必須） | |
| `all` | 一致するすべての要素（`--limit` まで） | 最初の要素のみ |
| `text` / `inner` / `attr=NAME` / `css=PROP` / `total` | 取得する値（いずれか 1 つ） | outerHTML |
| `--max-depth N` | 子孫をたどる深さ（0〜128。outerHTML と `inner` のみ） | 上限なし |
| `--max-bytes N` | 取得する値の合計の上限（1〜2097152 バイト） | 131072 |
| `--limit N` | `all` の要素数の上限（1〜200） | 20 |

空白やシェルの特殊文字を含むときは、例のように `key=value` 全体を引用符で囲みます。`total` は一致がなくても `0` を出して成功し、他の取得方法では一致なしをエラーにします。`total` は `all` や出力上限の指定と併用できません。出力を切った場合、人向けの出力では標準エラー、`--json` では `truncated` などのフィールドで知らせます。

`disnans dev dom selector=.message --json` の出力例（入力したセレクターは返しません。属性がない要素は `"present":false,"value":null`）:

```json
{"total":3,"returned":1,"truncated":false,"truncated_bytes":false,"truncated_depth":false,"matches":[{"present":true,"value":"<div class=\"message\">…</div>"}]}
```

`dom` は、パスワード欄などの値、秘密情報らしい属性、URL の認証情報とトークン、Bearer トークンと JWT を `[REDACTED]` にし、`<script>` の中身や直接指定していない `<style>` の中身は出しません。よくある形のみを伏せます。本文に書かれたパスワードや複数のノードに分かれた値は残ることがあります。**メッセージ本文や名前も含まれるため、出力に秘密が無いものとして扱わないでください。** この伏せ字は `eval` の結果や `screenshot` には適用しません。

## JavaScript の実行

```sh
disnans dev eval 'code=1 + 2'                            # 3
disnans dev eval 'code=await Promise.resolve(42)' --json
disnans dev eval 'code=const n = 2; return n * 3;'        # 6
echo 'document.querySelectorAll(".message").length' | disnans dev eval code=-
```

Promise の例の出力:

```json
{"type":"number","json_serializable":true,"value":42,"display":"42","truncated":false}
```

式はその値が結果になります。複数の文は `return` で値を返します。`code=-` は標準入力から UTF-8 で読みます。Promise は完了を待ちます（`--timeout-ms` は 100〜30000、既定 5000）。JSON にできない値（`undefined`・`123n`・関数・要素・`Map`・循環参照など）は説明の文字列（`--json` の `display`）になります。大きい値は省略します。例外は標準エラーにメッセージと、WebView が返す場合はスタックを表示して失敗します。構文エラーは、WebView が返す内容を表示します。`--json` では標準エラーに `code`・`message`・`stack`・`truncated` を持つ 1 行の JSON を出します。長い内容は切り、切ったことを知らせます。**`eval` の出力と例外には秘密が含まれうるため、そのまま共有しないでください。** 時間切れになっても、アプリ内ではコードの実行が続くことがあります。

## 通信と終了コード

通信は同じデバイス内で、OS の同じユーザーであれば別のログオンセッションからも接続できます。TCP ポートは使いません。CLI は要求を送る前に Linux の peer UID、または Windows のサーバープロセスとパイプの所有者 SID を確認します。Linux ではソケットのディレクトリが安全でない場合、またはアプリと CLI で `XDG_RUNTIME_DIR` が異なる場合は接続できないことがあります。Windows ではパイプ名が先に使われると有効化できませんが、検証できない相手には要求を送りません。

- アプリと CLI は同じ権限で動かしてください（Windows でアプリのみを管理者として起動すると、接続できないことがあります）。
- Linux のソケットのディレクトリは、自分が所有するモード 700 の実体が必要です。上位のディレクトリは、自分か root が所有する、リンクでないものに限り、他のユーザーが書き込めるものは使えません（`/tmp` のような root 所有の sticky ディレクトリは使えます）。
- 確認ダイアログの表示中にトレイの「開発者 CLI」を押すと、オンにする操作は取り消しになります。

既定では人向けに表示し、各コマンドで `--json` を指定できます。成功時は標準出力、エラーは標準エラーに出ます。終了コードは `0` が成功、`1` が失敗（一致なし、撮影失敗、コードの例外など）、`2` が引数や CSS セレクターの誤り、`3` がアプリ未起動・機能オフ・時間切れ・混雑です。
