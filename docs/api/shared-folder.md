# Disnans API: 共有フォルダ（REST と WebDAV）

最終更新: v0.2.110

全員で共有する 1 つのフォルダ（サーバーの共有の直下の `public/`）。REST（`/api/shared`）と WebDAV（`/dav/`）は同じ中身で、規則も同じ。ユーザー別の領域や所有者ごとの制限、容量上限は設けない。`attachments/` は仮想フォルダで、実体は共有の直下の `disnans-attachments/` に今の名前で保存する。
接続のしかた・認証ヘッダー・Tailscale Serve・バックアップは [server README](https://github.com/3pino/pino-works-server/blob/master/crates/disnans/README.md)。認証とエラーの形は [rest.md](rest.md)。プラグインからは [plugins/runtime.md](../plugins/runtime.md) の `files`。

## 共通の規則

- パスは共有フォルダからの相対（`docs/a.txt`）。区切りごとに名前を検査する: `..`・区切り文字・Windows で使えない文字（`: * ? " < > |`）・予約名（CON・NUL・COM1 など）・末尾の `.` や空白・`.disnans-` で始まる名前は拒否（`403`）
- 直下（ルート）に新しく作れるのは**フォルダのみ**。新しいファイルの作成（PUT・アップロード・コピー・他の場所からの移動）は `403`（ファイルは添付として送る。メッセージに添えると `attachments/` に入る）。`attachments` と `.trash` は予約名で、ルート直下のフォルダの名前にも使えない（`403`。大文字小文字は区別しない）。以前からあるルート直下のファイルは、読む・上書き・名前の変更・削除ができる。ゴミ箱から、ルート直下のファイルへは戻せない（`403`。項目はゴミ箱に残る）
- 直下の `attachments/` は添付の一覧（投稿された添付と、直接作った添付が並ぶ。`file_id` と `mime` が入り、投稿されたものは `message_id` も入る）。
  - 添付は、名前の変更と削除ができ、中身は上書きできない。同じ名前の添付があると、PUT・`copy`・`move`・ゴミ箱からの復元は `overwrite: true` でも失敗する。REST は `409 exists`。大文字と小文字、文字の組み立て方（NFC と NFD）のみが違う名前は、同じ名前として扱う
  - 添付の名前は NFC。NFD の名前では新しく作れない（`403`）
  - `attachments/<名前>` への PUT は新しい添付にする。変換（画像は WebP、サムネイル）は通常のアップロードと同じ
  - 直接作った空の添付で、どのメッセージにも付いていないものには、PUT で中身を入れられる
  - 名前の変更（`move`、`attachments/` の中のみ）は ID と中身が同じまま
  - 削除は誰でもできる。アプリの削除と WebDAV の `DELETE` は、添付をゴミ箱へ移す。`DELETE /api/shared/attachments/{名前}` は完全に削除する（[rest.md](rest.md) の「削除された添付」）
  - `attachments/` と共有フォルダの間の移動は `403`（コピーを使う）。コピーは可（共有 → `attachments/` は新しい添付になる）
  - フォルダの作成・フォルダの削除・`attachments` そのものの移動は `403`
  - 同じ名前のフォルダは `attachments/` の中には作れない（中はファイルのみ）
  - 添付の名前に `[` `]` `|` は使えない（リンクの書き方と衝突するため）。アップロードでは `_` に直し、`attachments/` への書き込みは `403`
- 書き込みは一時ファイルに書いてから差し替える（上書きでも既存の実体は書き換えない）
- シンボリックリンクは辿らず、一覧にも出さない
- 変更（作成・上書き・移動・コピー・削除）は、WebDAV でも REST でも `files.changed`（`{ path }`、変わった項目の相対パス）を全員に配信する。フォルダの一覧はその親を読み直す
- 失敗の `code`: `not_found`（404）、`forbidden`（403）、`exists`（409、同名がある）、`parent_missing`（409）、`too_large` / `insufficient_storage`、`deleted`（410、削除された添付）
- WebDAV の `DELETE /dav/` と `DELETE /dav/attachments` は `403`（フォルダごと消させない）

## REST（`/api/shared`）

| メソッド | パス | 内容 |
|---|---|---|
| GET | `/api/shared` | 直下の一覧（`SharedListing`） |
| GET | `/api/shared/{パス}` | フォルダなら一覧、ファイルなら中身（`Range` 可。`ETag` を返し、`If-None-Match` が同じなら `304`。ファイルの種類は拡張子で決まる）。`?thumb=1` を付けると、PDF の 1 ページ目のサムネイル（WebP。初めて頼まれたときに作り、ファイルが変わると作り直す。PDF でない・作れないなら `404`） |
| PUT | `/api/shared/{パス}` | 本文をそのパスのファイルにする（作成・上書き。`attachments/` は上書きできない。本文は任意の大きさ）。親のフォルダがなければ `409 parent_missing`。結果は `SharedEntry` |
| DELETE | `/api/shared/{パス}` | 削除（フォルダは中身ごと）。`204` |
| POST | `/api/shared` | フォルダの作成・移動・コピー。body は `SharedOp`: `{ op: "mkdir", path }` / `{ op: "move", from, to, overwrite? }` / `{ op: "copy", from, to, overwrite? }`（`overwrite` は省略で `false`）。結果は `SharedEntry` |

### 中身の版

- ファイルの `SharedEntry` には `version` が付く（ゴミ箱の直下の項目には無い）。中身が上書きされると変わる値で、中の形は決めない
- ファイルの URL の `?v=` が今の `version` なら `Cache-Control: private, max-age=31536000, immutable`、それ以外と `v` が無いときは `private, no-cache`（`?thumb=1` のサムネイルと `/api/files/{id}` も同じ）

### フォルダのコピー・移動

- `copy` はフォルダを中身ごと再帰してコピーする。宛先に同名のフォルダがあれば、`overwrite: true` でも常に `409 exists`（マージも削除もしない）。ファイルの上書きは `overwrite: true` でできる（`attachments/` は除く）
- 再帰コピーが `403` で失敗したとき、途中までのコピー先は残さない。シンボリックリンクはコピーしない
- 自分自身や子孫のフォルダへの `move` と `copy` は拒否する（`403`）
- `move` でも、宛先に同名のフォルダがあれば `overwrite: true` でも `409 exists`
- `attachments/` の中はフォルダを持てないので、フォルダのコピーの宛先にできない（`403`）

### ゴミ箱（仮想フォルダ `.trash/` と `/api/shared-trash`）

アプリの「ファイル」（同梱の Fixplor プラグイン）の「削除」はゴミ箱へ移す。`attachments/` の添付は、WebDAV の `DELETE` でもゴミ箱へ移る。共有フォルダの項目の WebDAV の `DELETE` と、`DELETE /api/shared/{パス}` は、**完全に削除**する。

ゴミ箱は、共有フォルダの直下に見える仮想フォルダ `.trash/` で、ふつうのフォルダと同じように一覧・開く・読む・コピーできる（マウントした WebDAV からも見える）。

- 直下の項目は `.trash/<26 文字の ULID>--<元の名前>`（ファイルもフォルダも）。別名は変わらず、拡張子を残し、UTF-8 で 255 バイト以下にする。ラッパーのフォルダは作らない
- `GET`・`PROPFIND`・読み取り（`Range` 可）・コピー（外へ出す）は、項目の中身（子孫）にも使える。添付へのコピーは新しい ID の添付になり、フォルダは `403`
- `DELETE`: 直下の項目ごとに完全削除（purge）する。中身の一部のみの削除は `403`
- `MOVE`: 元のパスぴったりへの移動のみが復元になる（添付の ID は変わらない）。それ以外の `MOVE`、中身の一部の変更、`.trash/` への `PUT`・`MKCOL` は `403`
- ゴミ箱の中の項目は `file_id` と `message_id` が `null`（削除された添付の ID を渡さない）。`mime` は残る
- 安全でないシンボリックリンクは隠し、`404` にする。処理中・壊れた項目への直接アクセスは `403`、存在しない・形が正しくない別名は `404`
- 一覧の `SharedEntry` に、任意の `trash` が付く（ふつうの項目にはない）。`{ kind: "root" }`（`.trash/` そのもの）、`{ kind: "item", entry: SharedTrashEntry }`（直下の項目。元の名前は `entry.original_path` から出す）、`{ kind: "descendant", id }`（中身。`id` は直下の項目の ID）
- `SharedTrashEntry` には、任意で `trash_path`（別名のパス）が付く
- WebDAV の `MOVE`・`COPY` で、移動元か移動先が仮想の `.trash/` のときは、`Overwrite` を常に `F` として扱う（dav-server は `T` のとき宛先を先に消すため、既存の宛先を守る）。宛先がすでにあれば `412`、親がなければ `404`、処理中・壊れた項目は `403`。マウントした OS の挙動は確認していない（HTTP/DAV のテストで確認した範囲）。`/api/shared-trash` の復元は、同名なら `409 exists`（`412` ではない）
- 共有フォルダに実在する `.trash`（大文字小文字は区別しない）がすでにあるときは、それを実際のフォルダとして読み書きでき、仮想のゴミ箱は無効になる（サーバーは WARN を出す。取り込み・隠す・上書きはしない。起動も失敗しない）。このときも下の `/api/shared-trash` は使える
- ルートのサイズ（`/api/shared-size`）に仮想のゴミ箱は入らない。`.trash` を指定すると、読める中身を数える

`/api/shared-trash`（アプリの削除・取り消しが使う）:

| メソッド | パス | 内容 |
|---|---|---|
| GET | `/api/shared-trash` | ゴミ箱の一覧。`SharedTrashListing`: `{ entries: SharedTrashEntry[] }` |
| POST | `/api/shared-trash` | `SharedTrashOp`。`{ op: "trash", path }` は共有のパスをゴミ箱へ移し、`SharedTrashEntry`（`{ id, original_path, kind, size, deleted_at, trash_path? }`）を返す。`{ op: "restore", id }` は元のパスへ戻し、`SharedEntry` を返す |
| DELETE | `/api/shared-trash/{id}` | その項目を完全に削除（purge）。`204` |

- `id` は 26 文字の ULID で、そのまま渡す
- 復元先に同名があれば `409 exists`、親のフォルダがなければ `409 parent_missing`（親を自動で作らない）
- 添付（`attachments/` の中）もゴミ箱へ移せ、復元できる。復元しても添付の ID は変わらず、投稿が残っていれば本文のリンクが再び使える。削除されたメッセージは復活しない。ゴミ箱にある間に元の投稿が削除されたときは、復元は元の ID のライブラリの添付として戻り、投稿は作り直さない
- 保存先は共有の直下の `.trash/` と DB のメタデータ。バックアップの対象に入る。保持期間と自動の削除（TTL）はなく、purge するまで残る
- `trash`・`restore`・`purge` も `files.changed` を配信する（元の項目の親を読み直す）

### フォルダのサイズ（`/api/shared-size`）

`GET /api/shared-size`（ルート）と `GET /api/shared-size/{パス}` は `{ size, files, dirs }` を返す（バイト数・ファイルの数・フォルダの数）。

- 数えるのは、要求したフォルダの**配下**のファイルとフォルダ。要求したフォルダ自身は `dirs` に入れない。ファイルを指定すると `files: 1`・`dirs: 0`
- ルートは、`attachments/`（仮想フォルダ）の中身を 1 回のみ合計に入れる（仮想の `.trash/` は入れない）
- シンボリックリンクは辿らず、数えない
- 一覧（`SharedEntry`）のフォルダの `size` は、従来どおり 0 のまま

## WebDAV（`/dav/`）

- 許可するメソッド: OPTIONS, PROPFIND, PROPPATCH, GET, HEAD, PUT, MKCOL, DELETE, MOVE, COPY, LOCK, UNLOCK
- `PROPPATCH` は、Windows の値（`Win32CreationTime`・`Win32LastModifiedTime`・`Win32LastAccessTime`・`Win32FileAttributes`）に成功を返す。保存するのは、共有フォルダの項目の更新日時のみ。添付の日時は、最初に投稿した時刻のまま。独自のプロパティと `.trash/` は `403`
- `MOVE`・`COPY` は、`Overwrite: F` でなければ、宛先のファイルを置き換える。宛先のフォルダと添付は置き換えない（失敗する）。`/dav/` と `/dav/attachments` は宛先にできない（`403`）
- `attachments/` フォルダそのものの削除・改名は 403（中のファイルの操作はできる）。ルートの削除も拒否する
- 添付は名前の変更と削除ができ、上書きする PUT・MOVE・COPY は `409`（`If-Match`・`If-None-Match`・`Overwrite: F` の指定があれば `412`）。`attachments/` と共有フォルダの間の移動は不可、コピーは可。添付の別名は、アップロードのときに決まり、同名は `名前 (2).拡張子`。名前に `[` `]` `|` は使えない
- 添付の `DELETE` はゴミ箱へ移す。中身のある添付への `PUT` を断った後、同じロックのまま届いた `DELETE` は、`423` で断ってロックを解く
- 書き込みは一時ファイル（`.disnans-tmp-*`）に書いてから rename する。上書きでも既存の実体の中身は書き換えない
- 認証は `/api` と同じ（whois）。CORS は `/api` にのみ付ける（`/dav` の OPTIONS は WebDAV の `DAV:` と `Allow` を返す必要があるため）
