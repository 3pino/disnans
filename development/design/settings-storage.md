# 設定の保存先

最終更新: v0.2.104

方針は「設定は原則サーバーに保存」。デバイス ID のように接続前に必要な情報はローカルに置く。サーバーのアドレスは Pinohub が持ち、Disnans には接続先の設定が無い。以下は現行の保存先。

| 現行の保存先 | 内容 |
|---|---|
| ユーザー共通 `/api/me/prefs` | テーマ、ホットキー、Enter キー、コマンドの別名、＋メニュー、メッセージの表示、ナビの項目、機器に依存しない通話の設定 |
| デバイスごと `/api/me/devices/{id}/prefs` | 通話の入力・出力機器、画面共有の FPS・画質（`screenShare`）、デバイスの種類、ナビバーを隠す、画面の向き、操作時の振動（`hapticsEnabled`）、プラグインの無効化・開発フォルダ、エクスプローラーのフォルダごとの表示・並び順（`explorerDirs`: パス → `{view, sortKey, sortOrder}`。200 件・24 KiB まで。超えたぶんはキーの昇順の後ろから捨てる） |
| ローカル | 開発ユーザー、デバイス ID、下書き、開発・実験フラグ、更新確認時刻（`updateCheckedAt`）、プラグインの保存データ、キャッシュなど |

## サーバーのアドレス

- GUI は `tauri-plugin-pinohub` で受け取る（`app/src/lib/stores/pinohubServer.svelte.ts`）。Pinohub のサーバーに `/disnans` を足して使う。CLI・TUI は `pinohub-link` で読む（`--server` が優先。PC では環境変数 `PINOHUB_SERVER_URL` で開発用のサーバーを指定できる）。
- GUI は受け取ったアドレスを `localStorage` の `disnans.pinohubServer` に残す。Pinohub が停止中などでアドレスを渡さないときは、残したアドレスで始める（サーバーが未設定の場合は除く）。アドレスが変わると、下書きを保存して読み込み直す。
- 下書きは接続先ごとに保存している。今のアドレスの下書きが無ければ、1 つ前のアドレスと以前の版が保存した接続先の下書きを 1 回だけ引き継ぐ。

## ローカルのファイル

場所は `~/.3pino-works/disnans/`（Windows は `%USERPROFILE%\.3pino-works\disnans\`、Android は `filesDir/3pino-works/disnans/`）。

Windows・Linux では、下の表の `local/` と `logs/` は `app/` の下にある。GUI が起動のときに一番上のものを `app/` に移し、移せないものは今の場所で使う（`LocalStore::move_default_folder_into_app`）。Android は移さない。

| ファイル | 内容 |
|---|---|
| `settings.jsonc` | 以前の版が保存した接続先（`server_url`）。今の版は下書きの引き継ぎにのみ読み、書き換えない |
| `drafts/<sha256>.json` | 下書き |
| `local/device.json` | surface ごとのデバイス ID、Pinohub から最後に聞いたデバイス名 |
| `local/window-state.json` | ウィンドウの大きさと位置 |
| `local/update-restart.json` | 更新の前に保存した画面と未送信の内容（`tauri-plugin-update-restart`。次の起動で取り出す） |
| `logs/` | 診断ログ（共通の `tauri-plugin-diag`。`app.log` は画面側、`native.log` は Android のサービス、`crash.log` は強制終了。それぞれ 1 世代前まで）。以前の版の `logs/diag/` はレポートに入れず、起動時に削除する |

- 正本は新しい場所。初回に以前の場所（XDG・APPDATA の `disnans/`、Android は `dataDir` の `config/`・`data/`）から写す。写せなければ、その起動の間は以前の場所で動き、次の起動でやり直す。
- 以前の場所にも同じ内容を書く（以前の版の GUI・TUI・CLI と Fixplor が読む）。以前の版が変えたものは、項目ごとに取り込む。規則は `crates/client-core/src/storage/unified.rs`。
- 以前の版の `disnans.diagLog` は起動のときに消す。
- `DISNANS_CLIENT_CONFIG_DIR` か `DISNANS_CLIENT_DATA_DIR` を指定したときは、新しい場所を使わない。

- 各項目の保存先・型・既定値・正規化の正本は `client-core/src/view/settings.rs` の `DEFINITIONS`。サーバーは prefs を JSON オブジェクトとして保存し、クライアントの core が表示用に正規化する。未知のキーは残す。
- ユーザーとデバイスの値はサーバーで合成しない。クライアントが両方を読み、デバイスの指定を優先する。
- Tauri の `api_prefs` / `api_set_prefs` は `{ raw, view }` を返す。`raw` は保存の下地、`view` は正規化した表示用。変更した項目のみを raw に加えて書き戻し、表示のために補った既定値を保存しない。デバイス設定は `api_device_prefs_read/write` が正規化した値を返す。
- 既定値の TS の写しは `defaults.json` と照合する。Rust を呼べないテストの環境は、その写しで欠けたキーのみを補う。`api_settings_definitions` は登録済みだが、GUI の設定画面を定義から生成する仕組みではない。
- 旧 localStorage は、サーバーに無い項目のみ取り込み、既存の値を上書きしない。元のキーは消さない。取り込みの値は raw に入れ、保存の応答を Rust が正規化する。＋メニューの版付き移行は TS に残す。
- 標準の画面共有の設定は、未設定を `screenShare: null` として区別する。旧プラグインのローカル値は、サーバーを読んだ後、標準側が未設定の場合のみ移す。起動時の変更は読み終わるまで送り出さず、サーバーの値に変更したキーのみを重ね、他の設定や未知のキーを消さない。
- Android の「操作時の振動」は `hapticsEnabled`（既定 true）で切り替える。通知の振動とは独立。明示的な振動と WebView 自身の長押しの合図に適用し、起動・設定変更・前面復帰時にネイティブのキャッシュへ同期する。サイレント・集中モードなどを優先し、OS の強制的な制限は迂回しない。IME など別アプリの振動は対象外。
- 画面の向き（`orientation`）の値は、`auto` がデバイスの設定に従う（既定）、`sensor` が自動回転（デバイスの設定を無視）、`media` がメディアのみ自動回転、`portrait` が縦の固定。`auto` は画面の「自動回転」ではない。以前の版は既定値の `auto` も保存し、その動作はデバイスの設定に従うものだったため、意味を変えていない。`sensor` を知らない版は `auto` として読む。起動用には、全画面のメディアを見ていないときの向きをネイティブに保存する。
- デバイス ID はクライアント発行の ULID。`LocalStore::device_id(Surface)` が surface ごとに保存し、再利用する。ID は認証情報ではない。デバイス一覧と prefs は別に保存する。
- デバイスの名前は tailnet の名前で、アプリでは付けない。起動のときに Pinohub（tauri-kit の `Server.device_name`・`device_id`）から聞いて登録する。聞けないときは、最後に聞いた名前、無ければ OS の名前。登録には Pinohub の ID（`pinohub_device`）も添える。
- **デバイス台数の上限は設けない**。ユーザーごとの ID の分離、名前・設定サイズの検査は維持する。API は [api/rest.md](../../docs/api/rest.md) を参照。
- 起動時はキャッシュを表示し、サーバーの応答で置き換える。ユーザー共通は `prefs.updated` で読み直す。デバイス設定の変更イベントはなく、設定画面やフォーカス・可視状態の復帰で読み直す（連続した再取得は 5 秒間抑制）。
- デバイスの一覧と削除は、Tauri の GUI（設定の「デバイス」）でできる。このデバイスは一覧から削除できない。TUI は設定の「接続」→「デバイス」で、このデバイスの名前を表示する。
