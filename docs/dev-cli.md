# 開発者 CLI（`3pino-works disnans dev`）

最終更新: v0.2.109

起動中の Windows・Linux のデスクトップ版 Disnans を、ターミナルから操作します。

`3pino-works disnans` は [Pinohub](https://github.com/3pino/pinohub) v0.3.29 以降のコマンドで、Disnans の CLI を呼びます。それが無いときは `disnans` を直に使います。Windows では、インストーラーが `disnans.exe`（アプリ本体とは別のファイル）を PATH に足します。

> Disnans の起動中は、このデバイスであなたが動かす他のプログラムも、Disnans を操作し、内容を読めます。

## コマンド

```sh
3pino-works disnans dev screenshot [PATH]
3pino-works disnans dev mobile [on|off]
3pino-works disnans dev dom <SELECTOR> [--all] [--text | --inner | --attr <NAME> | --css <PROP> | --count]
3pino-works disnans dev eval <CODE>
3pino-works disnans dev logs
```

各コマンドで `--json` を指定できます。

### screenshot

```sh
3pino-works disnans dev screenshot              # disnans-20260101-120000.png
3pino-works disnans dev screenshot theme.png    # 既存のファイルは上書き
```

Disnans の画面を PNG で保存し、パスを表示します。

### mobile

```sh
3pino-works disnans dev mobile on     # 幅に関係なくモバイルの表示
3pino-works disnans dev mobile off    # 幅で決まる表示に戻す
3pino-works disnans dev mobile        # on / off
```

ウィンドウの大きさは変わりません。`--json` は `forced`（`on` の間）と `is_mobile`（今の表示）を返します。

### dom

```sh
3pino-works disnans dev dom .message                          # 最初の要素の outerHTML
3pino-works disnans dev dom '.message .author' --all --text   # 一致したすべての要素のテキスト
3pino-works disnans dev dom 'a.link' --attr href              # 属性の値
3pino-works disnans dev dom html --css --accent               # 計算後の CSS の値
3pino-works disnans dev dom .message --count                  # 一致する数
```

| オプション | 内容 | 既定 |
|---|---|---|
| `--max-depth N` | 子孫をたどる深さ（0〜128。outerHTML と `--inner`） | 上限なし |
| `--max-bytes N` | 出力の上限（1〜2097152 バイト） | 131072 |
| `--limit N` | `--all` の要素数の上限（1〜200） | 20 |

パスワードやトークンらしい値は `[REDACTED]` になります。メッセージ本文や名前は、そのまま出力します。

### eval

```sh
3pino-works disnans dev eval '1 + 2'
3pino-works disnans dev eval 'const n = 2; return n * 3;'
echo 'document.title' | 3pino-works disnans dev eval -
```

式はその値が結果になります。複数の文は `return` で値を返します。Promise は完了を待ちます。待つ時間は `--timeout-ms`（100〜30000、既定 5000）で、時間切れのあともコードは動き続けることがあります。結果と例外は伏せ字にしません。

### logs

```sh
3pino-works disnans dev logs
```

起動してからの警告とエラー、プラグインの `console` の出力を、時刻と出どころ（プラグインの `id` か `app`）を付けて表示します。直近の 200 件が残ります。URL の認証情報と秘密らしいパラメータ、`Bearer` のトークン、JWT は `[REDACTED]` になります。それ以外（`token=…` や `password: …` のような文、プラグインが出力した本文など）は、そのまま表示します。診断ログには加えません。

## 終了コード

| コード | 意味 |
|---|---|
| `0` | 成功 |
| `1` | 失敗（一致なし、撮影の失敗、コードの例外など） |
| `2` | 引数や CSS セレクターの誤り |
| `3` | アプリが起動していない、応答がない、処理中 |

Linux では、アプリと CLI の `XDG_RUNTIME_DIR` が同じである必要があります。

Windows でアプリを管理者として実行している場合、または昇格状態を判定できない場合（UAC が無効な環境を含む）は、接続できません。
