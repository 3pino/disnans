# アーキテクチャ（クライアントの分担と共通表示データ）

最終更新: v0.2.99-beta.1

通信の契約は [api/rest.md](../../docs/api/rest.md)、設定の保存先は [settings-storage.md](settings-storage.md)、TUI は [tui.md](tui.md)、設定画面とナビバーの共通の木は [ui-tree.md](ui-tree.md)。クレートの境界は [crates/client-core/README.md](../../crates/client-core/README.md)。

## 見た目と共通部品

見た目（トークン・リセット・共通部品のクラス）は、共有パッケージ **[@3pino/design-system](https://github.com/3pino/design-system)** にある。説明は同リポジトリの `DESIGN.md`。

- 取り込み: `app/package.json` の依存と、`app/src/app.css` の `@import '@3pino/design-system'`
- 本体のみのスタイル（検索ヒットの強調、チャット画面）は、`app.css` と各コンポーネントの `<style>` に置く
- 更新: 共有側でタグを打ち、依存のタグを更新する
- 部品や DOM を変えるときは、共有側の CSS と、UI 部品のパッケージ（下）・`lib/plugins/ui.ts`・[プラグインの UI 部品](../../docs/plugins/ui.md) をそろえる
- 見た目の最終確認は利用者が行う

## UI 部品

小さな UI 部品（ボタン・メニュー・ダイアログ・設定の行・トグル・並べ替えのリストなど）は、共有パッケージ **[@3pino/ui-kit-web](https://github.com/3pino/ui-kit-web#readme)** にある。

- パッケージは Svelte の部品を提供する。見た目の正は `@3pino/design-system` のクラス
- プラグインの `disnans.ui`（`app/src/lib/plugins/ui.ts`）は、同じ Svelte の部品を **mount して**、できた DOM の要素を渡す。`ui/*.svelte` は、プラグインの引数（文字・要素・コールバック）を部品へ渡す薄い包み。`ui/mount.ts` が mount と後始末（画面から外れた要素の unmount、メニュー・モーダルの閉じ方。プラグインを外すときは `cleanupPluginUi`）、`ui/detachedEvents.ts` が、まだ document につながっていない要素でも押す・入力するが効くようにする（Svelte のイベントの委譲は、つながるまで受け手がいないため）。引数のエラーの種類と、トースト・確認・戻る・没入モードなど本体の機能は ui.ts がつなぐ
- アプリ固有の処理は共有パッケージの API で登録する: アプリのロゴ（`defineBuiltinIcon`。`lib/icons.svelte.ts`）、Android の振動（`setHaptics`。`lib/haptics.ts`）
- 取り込み: `app/package.json` の依存（タグ指定）。ソースのまま配られるので、`app/vite.config.ts` で事前バンドルから外している（`optimizeDeps.exclude`）。更新は共有側でタグを打ち、依存のタグを更新する

## コアプラグイン（同梱のプラグイン）

- `app/core-plugins.lock.json` が、同梱するプラグインの版（リポジトリ・タグ・manifest・4 ファイルの sha256）を決める。`app/scripts/fetch-core-plugins.mjs`（`predev`・`prebuild` で動く）が GitHub のリリースから取り、sha256 と manifest を照合して `app/public/core-plugins/<id>/` に置く（取得のキャッシュは `app/.cache/`。どちらも Git には入れない）。
- 読み込みは `lib/plugins/host.svelte.ts` の `wanted()`。コアは利用者の設定でオフにできず、同じ ID の配布・開発用のものより優先する。
- 開発用の上書き: 環境変数 `DISNANS_CORE_PLUGIN_DIR_fixplor=<フォルダ>` を付けて `npm run dev` / `node scripts/fetch-core-plugins.mjs` すると、そのフォルダの 4 ファイルを同梱に使う（lock の sha256 は確かめない・キャッシュに書かない・警告を出す・CI では失敗する）。ローカルのプラグインの試験用。
- 「ファイル」は、コアプラグインの Fixplor（ナビの項目・全画面の view）。他のプラグインと同じホスト API で描画とファイル操作を行う。
- 詳しくは [core-plugins.md](core-plugins.md)。

## 共有フォルダ（本体に残るもの）

共有フォルダを見る画面（一覧・選択・コピー／移動・ゴミ箱・プロパティ）は、**内蔵の画面を削除しました**（API 20）。今は同梱のプラグイン（Fixplor）が、`this.files` を使って画面を描きます。本体には通信、本文のリンク、プラグイン API が残ります。

- 置き場所と通信: `lib/transport/shared.ts`（`/api/shared`・`/api/shared-trash`・`/api/shared-size`）、`lib/sharedPath.ts`（パスの URL・親・名前）、`lib/sharedUrls.ts`（項目の読む URL。プラグインの `files.url` も使う）
- 本文のファイルリンク・添付の一覧の写し: `lib/stores/sharedIndex.svelte.ts`（`lib/stores/dirIndex.svelte.ts` の `DirIndex` を使う）。`files.changed`・再接続で読み直すとき、読めていた中身は読み終わるまで見せたままにする（捨てると、画像の埋め込みが縮んで一覧の位置がずれる）。接続先が変わったときのみ捨てる。本文の `[[名前]]`（`/` なし）は `attachments/名前` として引く（`linkPath`）
- プラグインへの口: `lib/plugins/files.ts`（`this.files`）、`lib/plugins/sharedPicker.ts` と `components/SharedPicker.svelte`（ファイルの選択）、`lib/linkOpener.svelte.ts`（本文のリンクを開く口）、`lib/dropFiles.ts`（OS からのドロップ）、`lib/sharedDrag.ts`（ドラッグの印の値）
- 移行: `lib/legacyExplorer.ts` は旧内蔵エクスプローラーの表示をプラグインの `legacyData` に出し、`lib/legacyNavIds.ts` は `app:open-files` を `plugin-nav:fixplor:files` に読み替える。`@3pino/explorer-kit` に依存するのは Fixplor 側。

## 土台（@3pino/app-kit-web）と本体の画面の状態

アプリの土台は [@3pino/app-kit-web](https://github.com/3pino/app-kit-web#readme) から取り込む。アプリ固有の状態は Disnans に置く。共有パッケージの固定版は [`app/package.json`](../../app/package.json) を参照。

- `core/`（TypeScript）: プラットフォームの判定（Rust の注入値の名前は `app/src/lib/platformGlobal.ts` で `__APP_PLATFORM__` に決める）・storage・localKeys の照合・invokeNative・戻る操作の履歴への接続・Esc の順・クリップボード・ドロップの既定動作・拡大と移動の計算など。
- `shell/`: 画面の土台の状態 `Shell`（トースト・確認・拡大表示・戻る操作の層）と、部品 `Toasts.svelte`・`ConfirmDialog.svelte`。

拡大表示の部品（写真・PDF・ライブ映像の全画面）は、共有パッケージ [@3pino/viewer-kit-web](https://github.com/3pino/viewer-kit-web#readme)から取り込む。`LightboxView`・ビューアー（画像・PDF・テキスト・動画）・`PdfThumb`・前後の決まりと型を持つ。URL・保存・エラーの文・種類の見分け・チャットの一覧は Disnans が渡す（`components/Lightbox.svelte` が `ondownload`（Tauri の直接保存）と `errorText` を渡し、`lib/viewers.ts` が種類を決める）。PDF のサムネイル（`components/PdfThumb.svelte`）は、サーバーが作った 1 ページ目の画像（`serverPdfThumbUrl`）を先に使い、無い・読めないときのみ viewer-kit-web の `PdfThumb`（pdf.js）で描く。拡大中の画像はホイール（トラックパッドの 2 本指のスクロール）で動かせ、見切れた上下を見られる（Fixplor のプレビューと同じ部品）。128px 以下の画像は、整数倍に拡大し、ぼかさない。テキスト（種類か拡張子が文字と分かる添付・ファイルリンク）は、押すと拡大表示で色付きで開く（保存は拡大表示のボタン。`textLightboxItem`）。知らない拡張子は、これまでどおり保存になる（Fixplor は中身を読んで決めるが、チャットは開く前に分かるものに限る）。共有の全画面（`ScreenShareViewer`）は同じ `LightboxView` を props で使う。

動画の添付・ファイルリンクは、画像と同じ拡大表示で再生する。前後は、チャットの画像と動画をたどる。

- 形式: mp4・m4v・webm・mov・mkv・ogv（`lib/fileLink.ts` の `isVideo`）。他は、これまでどおり保存になる。
- 読み込み: サーバーの `/api/files/{id}`・`/api/shared/{パス}` を、そのまま `<video>` の `src` にする。サーバーは Range に対応し、利用者は接続元の Tailscale で分かるので、ヘッダーは要らない。
- タイムライン: 画像と同じ列に、動画の最初のフレームと動画の印を出す（`components/VideoCard.svelte`）。枠の大きさは画像と同じ CSS で決める。動画の縦横の大きさはサムネイルを作ったときに分かり、localStorage の `disnans.videoSizes` に残して、次からは最初の描画に使う。分かるまでは 1280×720 の画像と同じ大きさ。枠は 40px より小さくしない。0.2 秒で出ないときと、作れないときは、枠の中に動画のアイコン・名前・大きさを出す。表示の上の端より上から始まる枠の大きさが変わるときは、読んでいる位置がずれないようにスクロールする（`lib/keepPlace.ts`）。動画の全体は、押すまで読まない。
- サムネイル（`lib/videoThumb.ts`・`lib/videoParts.ts`・`lib/videoThumbStore.ts`）: 受信の側で作るので、サーバーは関わらず、投稿済みの動画にも出る。MP4・MOV は索引（`moov`。末尾にあってもよい）から位置を調べ、最初の 6 フレームまで（描けなければ 60 フレームまで）を Range で読む。索引の無い形式は、先頭の 256 KiB・1 MiB・4 MiB の順に読む。1 本で読むのは 8 MiB まで（Android は 3 MiB まで）。`blob:` の `<video>` の最初のフレームをキャンバスに描く（高さは 320px × 画面の密度（2 倍まで）、幅はその 3 倍まで）。作るのは画面の近くの動画のみで、同時に 2 本まで。できた画像は IndexedDB `disnans-video-thumbs` に残す（500 件まで）。作れなかった動画も覚えて、7 日は読まない。Linux では、GPU で読んだフレームがキャンバスに正しく描けないので、WebKitGTK の GL の映像出力を使わない（`lib.rs` の `WEBKIT_GST_DISABLE_GL_SINK=1`）。
- ウィンドウを閉じたとき: デスクトップは隠すのみで画面が動き続けるので、Rust のイベント `disnans:window-closed` で拡大表示を閉じる。
- Android の全画面: `FullscreenVideoClient.kt`。wry の WebChromeClient は全画面をすぐ終えるので、これで包む。wry を上げるときは、上書きする処理が増えていないかを確認する。

`@3pino/app-kit-web` は更新状態の管理（`lib/updateBackend.ts` が Tauri へつなぐ）、設定の項目の部品、OS のドロップの部品、診断ログの画面を提供する。設定の木の描画と読み書きは Disnans に残る。Rust 側は [3pino/tauri-kit](https://github.com/3pino/tauri-kit#readme) の APK 更新・振動・Pinohub 連携・診断ログなどを使う。MediaStore の保存と開く操作は `plugins/media-store` が持つ。

Disnans に残るもの: `app/src/lib/platform.ts`（方針 `capabilities`）、`app/src/lib/stores/ui.svelte.ts`（タブ・パネル・通話・設定・検索・遷移の履歴。土台の `Shell` を `shell` として持ち、メンバーを委ねる）、`app/src/components/Toasts.svelte`・`ConfirmDialog.svelte`（土台の部品に ui の値と送り主のアイコンを渡すのみ）、システムバー・通知など、アプリごとの Tauri プラグインと結び付くもの。

呼び出し側は `ui` を使い、`toast`・`confirm`・`lightbox`・`back` なども `ui` 経由で呼ぶ。

## 接続の表示

帯とポップアップは無い。開いたときは会話の位置に原因・経路・操作を、使用中に切れたときは通知 1 回と入力欄のアイコン（押すと設定の「接続」）を出す。

- 時期: `app/src/lib/stores/outage.svelte.ts`。1.5 秒までは何も出さず、その後は「接続中」。確かな原因はすぐ、他は遅くとも 15 秒で出す。画面が隠れている間は数えない。
- 原因: `app/src/lib/connectionCause.ts`。Pinohub の状態、デバイスのネットワーク・日時の設定（Android）、サーバーに 1 回尋ねた結果（`api_probe`。`crates/client-core/src/probe.rs`）から決める。サーバーが返事をする間は、Pinohub とネットワークを原因にしない。
- 利用者が直せる原因には操作を、サーバーの管理者が直す原因には問い合わせの文のみを出す。例外の文は画面に出さず、診断ログに残す。
- 通話は別の接続を持つので、通話のバーに「再接続中」を出すのみ。

## 未確定の送信の保存

送信中・未送信の発言と、未確定の編集・削除・リアクションは、変わるたびに利用者 ID ごとに IndexedDB `disnans-unsent` に保存する（`app/src/lib/stores/unsent.ts`）。アプリの終了、端末の再起動、更新の前後で同じ仕組みを使う。

- 次の起動の最初の接続で復元する。利用者が送信してから 10 分以内のものは自動で再送する。それより古い発言は「送信できませんでした」。古い操作は実行せず、サーバーに反映されていない場合のみ通知する。
- 時計が戻った場合も、古い扱いにする。起動したままスリープをまたいだものも同じ。
- 接続の利用者が変わったら、前の利用者の分は画面とメモリから外して送らない。保存に残り、その利用者に戻った時に扱う。利用者 ID はサーバーごとに別なので、サーバーも固定される。
- 添付のある発言は、本文に埋め込んだ添付の ID も付けて送る。無くなった添付があれば、サーバーは投稿しない（同じ名前の別の添付は付かない）。
- 重複を判定しないサーバーに書き込んだ発言は、再送せず「送信できたか確認できません」。
- 「取り消す」は、書き込んだ発言では `POST /api/messages/cancel` の応答の後に消す。応答が無かった発言の「再送」は、取り消しをもう一度確認し、未投稿なら新しい `client_id` で送る。

## 更新のときの保存と復元

アプリ内の更新ボタンと Pinohub の更新は、tauri-kit の `tauri-plugin-update-restart`（JS は app-kit-web の `core/updateRestart`）を使う。Disnans の登録は `app/src/lib/updateRestart/register.svelte.ts` にまとめ、起動時（`App.svelte`）に一度取り付ける。

| 名前 | 内容 |
|---|---|
| `screen` | タブ、パネル、設定の画面と履歴（10 分より古ければ戻さない）。プラグインのパネルは読み込んでから開く。検索と、プラグインが作る一覧のパネルは戻さない |
| `messages` | 保存しない（上の仕組みが持つ）。v0.2.98 以前が保存した内容の復元のみ |
| `composer` | 添付し終えていないファイル（復元後に入力欄へ添付し直す）と、保存できなかった下書き |
| `reply`・`edit` | 返信先と、開いていた編集 |

- 途中の作業は「通話中」（通話・画面共有）と「送信中」（発言、添付、コマンドの実行、プラグインのアップロード）。Android の通話は Kotlin 側でも登録する（[Android の通話](android-call.md)）。
- 添付し終えていないファイルは、加えた時点で IndexedDB `disnans-update` に写し、添付できた時・取り消した時に削除する。終了の前に書き終えられないファイルがある場合、`composer` の保存は失敗し、理由を画面に出す（更新しない）。残ったものは、起動の後に削除する（残すものが無ければ、データベースごと削除する）。
- 保存する値には接続先と利用者を付ける。プラグインが復元の内容を渡すのは 1 回のみなので、`disnans.update.held` に置き、同じ利用者で接続した時に戻す（利用者の ID はサーバーが発行する。サーバーのアドレスの書き方は変わりうるので、照合に使わない）。違う場合は戻さずに持ち続ける。
- Android は更新の準備（`prepare`）の後もアプリが動き続ける。その後に送信・保存・キャンセルした返信先と編集は記録して（`disnans.update.closed`）、復元しない。後の保存が失敗して前の復元ファイルが残ることがあるので、この記録は保存の時に消さない。
- `messages`・`composer`・`reply`・`edit`（`keep`）の保存は、残せない場合に `null` を返さず例外にする。例外と 3 秒の超過では、終了しない。
- 背景にある間は WebView が動かないことがあるので、`screen` と `keep` の内容を、背景に移るときと変わるたびに（返信先の削除、添付の完了など）プラグインへ先に渡す（`changed()`）。保存の依頼を受け取れないときは、その内容が保存される。先に渡すときは、下書きを書き込まず、アップロードを止めない。書き終えていないファイルがある間は、渡さない。未送信の発言はデバイスにあるので、渡さない。
- `changed()` の effect は、閉じた返信先と編集を記録する effect の後に置く。`changed()` はその場で保存するので、先に動くと、閉じたことを記録できない。
- 復元ファイルは旧版が書いて新版が読む。保存する値の形は、旧版の内容も読める変更に限る。
- デスクトップのウィンドウは非表示で作り（`tauri.<os>.conf.json`）、起動時にアプリが出す。`--hidden` は出さずにトレイで始める。更新の後はプラグインが更新前の表示・非表示に戻す。

## 診断ログ

共通の `tauri-plugin-diag`（tauri-kit）と画面（app-kit-web の `DiagnosticsPage`）を使う。Disnans 側は、送信先・以前の版のログ・panic の記録（`app/src-tauri/src/diag.rs`）、画面側の記録（`app/src/lib/diagCapture.ts`）、レポートの先頭の状態（`app/src/lib/diagContext.ts`）、Android の通知・通話の記録（notifier の `DiagLog.kt`）を持つ。

レポートはサーバーに送れるので、発言の本文・下書き・添付の名前・人の名前はどの記録にも書かない。例外の文はそれらを含みうるので、画面側は `app/src/lib/logSafe.ts` を通し（アプリが内容を固定したエラーは `AppError` にすると文が残る）、Android は `NativeLog` が既定で型と場所のみを書く。プラグインのモジュールには記録しない console を渡し、プラグインの例外は種類のみを書く。

共通の部品は同じ文の行を間引く（最長 10 分に 1 回）。接続・前面と背面・通話の状態の変化を書く行には連番を付ける（画面側は `logSafe.ts` の `numbered`、Android は `DiagLog.numbered`）。

## クライアントと共通表示データ

- 製品の GUI は Tauri（Windows・Linux・Android）。チャットは Rust の接続を使う。製品としてのブラウザー対応はしない。`vite dev` は Tauri の接続先と、テスト（vitest・`app/scripts/touch-check.mjs` の Chromium）のためにあり、通常のブラウザーから実サーバーへつなぐ経路は持たない。
- GUI と CLI/TUI は同じバージョンで配布する前提。共通表示データの版ずれを吸収する契約は設けない。
- `crates/client-core/src/view/` は「何を出すか」を決める。HTML、文字幅、折り返し、色などの描画は持たない。GUI は Svelte、TUI は ratatui で描画する。
- 本文の Markdown の木は Rust で作り、履歴・検索・チャットイベントの応答に付ける。一覧の各メッセージについて別々に invoke しない。Android の受け渡しは JSON の base64 なので、追加するデータ量に注意する。
- 送信中・編集の仮表示は `api_markdown_tree(body)` を操作ごとに 1 回のみ呼ぶ。返るまでは改行・メンションのみのプレーン表示。古い本文の木は使わず、結果が返った時点で本文が一致するときのみ付ける。失敗しても送信を再試行しない。
- Rust を呼べない環境（テストなど）ではプレーン表示。製品用の解析を TypeScript に二重に持たない。
- 続けての投稿（同じ人・5 分）と日付の区切りは GUI に判定を残し、core への一本化はしない（決定）。未読の線で続きを切ることや送信中の末尾追加は GUI のみの規則で、ローカルの時刻帯や履歴のページの継ぎ目も GUI が扱う。計算は 5000 件でも約 1ms（Node での計測）で、invoke にすると更新のたびに IPC が増え、WASM にするには view の別クレート化が要る。続きの判定は Rust と共通の fixture で一致を保つ。続きの判定にスレッドの条件は含めない。
- メンションの表示名は GUI の users マップから差し込む。通知文言はサーバーが作る。「不明なユーザー」は Rust・TS それぞれ 1 つの定数にまとめ、fixture で照合する。
- 入力欄の補完（`@`・`:`・行頭の `/`）の規則は、core の `view/suggest.rs` と GUI の `app/src/lib/suggest/` が持ち、`fixtures/suggest/` で一致を確かめる。絵文字の表は core の `view/emoji.rs` が正で、GUI へは生成物（`emojiNames.generated.ts`）として出す。
- fixture は `crates/client-core/tests/fixtures/view/` と `fixtures/prefs/`。削除した TS の解析・正規化の出力も Rust 側の回帰テストとして残す。fixture 外の入力まで旧 TS と完全に同一である保証はない。
