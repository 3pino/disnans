//! 添付・共有フォルダのファイルを、ブラウザを経由せず直接保存する（Tauri 版）。
//!
//! - 取得は client-core の `RestClient::download`（開発用ヘッダー・証明書の設定は読取・書込と同じ。時間制限なし）。
//! - デスクトップ: ダウンロードフォルダへ、同じ名前を上書きせず保存する（`name (2).ext` と番号を付ける）。
//!   保存先は、取得が終わるまで予約しておき、途中で失敗したら消す（中途半端なファイルを残さない）。
//! - Android: いったんキャッシュの一時ファイルへ書き、Kotlin（media-store プラグイン）が MediaStore の Downloads へ移す。
//! - 「開く」は、この実行で保存したものだけ（ハンドルで引く）。任意のパスは開かない。

use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use disnans_client_core::{ReadFailure, RestClient, ServerUrl, SharedDownload};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State, Wry};

pub const MAX_DOWNLOAD_BYTES: u64 = 2 * 1024 * 1024 * 1024;
#[cfg(any(target_os = "android", test))]
pub const MAX_DRAG_BYTES: u64 = 100 * 1024 * 1024;
/// Upper bound on drag cache file name length in UTF-8 bytes (Android filesystem limit).
#[cfg(any(target_os = "android", test))]
const MAX_NAME_BYTES: usize = 255;
const MAX_NAME_TRIES: u32 = 1000;
/// 「開く」のために覚えておく、この実行で保存したものの数
const MAX_REMEMBERED: usize = 64;
const MAX_NAME_CHARS: usize = 200;

/// 取得してよい API のパスか（`/api/files/...` と `/api/shared/...` だけ。クエリ・区切りの `\`・`..` は使わない）
pub fn is_download_path(path: &str) -> bool {
    let allowed = path.starts_with("/api/files/") || path.starts_with("/api/shared/");
    allowed
        && path.len() <= 4096
        && !path
            .chars()
            .any(|c| c.is_control() || matches!(c, '?' | '#' | '\\'))
        && !path.split('/').any(|seg| seg == "." || seg == "..")
}

/// 保存名。区切り・Windows で使えない文字・制御文字は `_` にし、前後の空白と末尾の `.`・空白は捨てる。
/// 空・`.`・`..` は `download` にする。Windows の予約名（CON・NUL など）は先頭に `_` を付ける。
pub fn sanitize_name(raw: &str) -> String {
    let replaced: String = raw
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let mut name = replaced.trim().trim_end_matches(['.', ' ']).to_owned();
    if name.is_empty() || name == "." || name == ".." {
        name = "download".to_owned();
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if is_reserved_windows_name(&stem) {
        name = format!("_{name}");
    }
    truncate_keeping_extension(&name, MAX_NAME_CHARS)
}

fn is_reserved_windows_name(stem: &str) -> bool {
    matches!(stem, "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit()
            && stem.as_bytes()[3] != b'0')
}

/// 拡張子が長すぎるときは、拡張子も切る
fn truncate_keeping_extension(name: &str, max: usize) -> String {
    if name.chars().count() <= max {
        return name.to_owned();
    }
    let (stem, ext) = split_extension(name);
    let ext_len = ext.chars().count();
    if ext_len > 16 || ext_len >= max {
        return name.chars().take(max).collect();
    }
    let keep = max - ext_len;
    let mut out: String = stem.chars().take(keep).collect();
    out.push_str(ext);
    out
}

/// 先頭の `.` だけの名前（隠しファイル）には拡張子が無い
fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    }
}

/// n 番目の候補の名前（1 番目は元の名前）。`archive.tar.gz` → `archive.tar (2).gz`、`.bashrc` → `.bashrc (2)`、`docs` → `docs (2)`
pub fn candidate_name(name: &str, n: u32) -> String {
    if n <= 1 {
        return name.to_owned();
    }
    let (stem, ext) = split_extension(name);
    format!("{stem} ({n}){ext}")
}

#[cfg(any(target_os = "android", test))]
pub fn mime_for(name: &str) -> &'static str {
    let (_, ext) = split_extension(name);
    disnans_shared::mime::for_extension(ext.trim_start_matches('.'))
        .unwrap_or("application/octet-stream")
}

/// 空き容量が足りないことを表す OS のエラー番号（Linux は ENOSPC、Windows は ERROR_DISK_FULL・ERROR_HANDLE_DISK_FULL）
fn is_disk_full(raw: Option<i32>) -> bool {
    #[cfg(unix)]
    {
        raw == Some(28)
    }
    #[cfg(windows)]
    {
        matches!(raw, Some(112) | Some(39))
    }
}

fn fail(code: &str, message: &str) -> ReadFailure {
    ReadFailure {
        status: None,
        code: code.to_owned(),
        message: message.to_owned(),
    }
}

/// パスや OS の文言は出さない
fn io_failure(err: &std::io::Error) -> ReadFailure {
    if err.kind() == ErrorKind::PermissionDenied {
        fail("permission", "保存先に書き込めませんでした")
    } else if is_disk_full(err.raw_os_error()) {
        fail("no_space", "保存先の空き容量が足りません")
    } else {
        fail("io", "保存できませんでした")
    }
}

fn reserve(dir: &Path, name: &str) -> Result<(PathBuf, File), ReadFailure> {
    for n in 1..=MAX_NAME_TRIES {
        let path = dir.join(candidate_name(name, n));
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((path, file)),
            Err(err) if err.kind() == ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(io_failure(&err)),
        }
    }
    Err(fail("io", "保存先の名前が決まりませんでした"))
}

#[cfg(any(target_os = "android", test))]
pub fn truncate_utf8_bytes_keeping_ext(name: &str, max_bytes: usize) -> String {
    if name.len() <= max_bytes {
        return name.to_owned();
    }
    let (stem, ext) = split_extension(name);
    let use_ext = if ext.len() < max_bytes.saturating_sub(1) {
        ext
    } else {
        ""
    };
    let stem_limit = max_bytes.saturating_sub(use_ext.len());
    let mut out = String::new();
    let source = if use_ext.is_empty() { name } else { stem };
    for ch in source.chars() {
        if out.len() + ch.len_utf8() > stem_limit {
            break;
        }
        out.push(ch);
    }
    out.push_str(use_ext);
    if out.is_empty() || out == "." || out == ".." {
        "download".to_owned()
    } else {
        out
    }
}

async fn stream_to(download: &mut SharedDownload, file: &mut File) -> Result<(), ReadFailure> {
    stream_to_bounded(download, file, MAX_DOWNLOAD_BYTES, "大きすぎるため保存しません").await
}

async fn stream_to_bounded(
    download: &mut SharedDownload,
    file: &mut File,
    max_bytes: u64,
    too_large_msg: &str,
) -> Result<(), ReadFailure> {
    stream_to_bounded_cancellable(download, file, max_bytes, too_large_msg, None).await
}

async fn stream_to_bounded_cancellable(
    download: &mut SharedDownload,
    file: &mut File,
    max_bytes: u64,
    too_large_msg: &str,
    cancelled: Option<&std::sync::atomic::AtomicBool>,
) -> Result<(), ReadFailure> {
    let mut total: u64 = 0;
    loop {
        if cancelled.is_some_and(|c| c.load(Ordering::Relaxed)) {
            return Err(fail("aborted", "取り消しました"));
        }
        let Some(chunk) = download.chunk().await? else {
            break;
        };
        if cancelled.is_some_and(|c| c.load(Ordering::Relaxed)) {
            return Err(fail("aborted", "取り消しました"));
        }
        total += chunk.len() as u64;
        if total > max_bytes {
            return Err(fail("too_large", too_large_msg));
        }
        file.write_all(&chunk).map_err(|err| io_failure(&err))?;
    }
    file.flush().map_err(|err| io_failure(&err))
}

/// Android は開くときに型も要る
#[cfg(not(target_os = "android"))]
enum Saved {
    Path(PathBuf),
}

#[cfg(target_os = "android")]
enum Saved {
    Uri { uri: String, mime: String },
}

#[derive(Default)]
pub struct DownloadRegistry {
    items: Mutex<VecDeque<(String, Saved)>>,
    next: AtomicU64,
}

impl DownloadRegistry {
    fn remember(&self, saved: Saved) -> String {
        let handle = format!("dl{}", self.next.fetch_add(1, Ordering::Relaxed) + 1);
        let mut items = self.items.lock().unwrap_or_else(|e| e.into_inner());
        if items.len() >= MAX_REMEMBERED {
            items.pop_front();
        }
        items.push_back((handle.clone(), saved));
        handle
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DownloadArgs {
    pub server: String,
    #[serde(default)]
    pub dev_user: Option<String>,
    pub path: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Downloaded {
    pub handle: String,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenArgs {
    pub handle: String,
}

fn client(server: &str, dev_user: Option<&str>) -> Result<RestClient, ReadFailure> {
    let url = ServerUrl::parse(server)
        .map_err(|_| ReadFailure::invalid_request("サーバー URL が不正です"))?;
    RestClient::new(url, dev_user).map_err(ReadFailure::from)
}

#[tauri::command]
pub async fn api_download(
    app: AppHandle<Wry>,
    registry: State<'_, DownloadRegistry>,
    args: DownloadArgs,
) -> Result<Downloaded, ReadFailure> {
    if !is_download_path(&args.path) {
        return Err(ReadFailure::invalid_request("取得できないパスです"));
    }
    let name = sanitize_name(&args.name);
    let mut download = client(&args.server, args.dev_user.as_deref())?
        .download(&args.path)
        .await?;
    if download.len().is_some_and(|len| len > MAX_DOWNLOAD_BYTES) {
        return Err(fail("too_large", "大きすぎるため保存しません"));
    }
    let (saved, saved_name) = save(&app, &mut download, &name).await?;
    let handle = registry.remember(saved);
    Ok(Downloaded {
        handle,
        name: saved_name,
    })
}

#[cfg(target_os = "android")]
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedDrag {
    pub path: String,
    pub name: String,
    pub mime: String,
}

#[cfg(target_os = "android")]
fn drag_cache_key(server: &str, path: &str) -> String {
    fn fnv1a(seed: u64, data: &[u8]) -> u64 {
        let mut h = seed;
        for &b in data {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x100000001b3);
        }
        h
    }
    let bytes = format!("{server}\0{path}").into_bytes();
    let a = fnv1a(0xcbf29ce484222325, &bytes);
    let b = fnv1a(0x84222325cbf29ce4, &bytes);
    format!("{a:016x}{b:016x}")
}

#[cfg(target_os = "android")]
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PrepareDragArgs {
    pub server: String,
    #[serde(default)]
    pub dev_user: Option<String>,
    pub path: String,
    pub name: String,
    #[serde(default)]
    pub cancel_id: Option<String>,
}

#[cfg(target_os = "android")]
#[derive(Default)]
pub struct DragCancelRegistry {
    active: Mutex<std::collections::HashMap<String, std::sync::Arc<std::sync::atomic::AtomicBool>>>,
}

#[cfg(target_os = "android")]
struct DragCancelGuard<'a> {
    registry: &'a DragCancelRegistry,
    id: String,
}

#[cfg(target_os = "android")]
impl Drop for DragCancelGuard<'_> {
    fn drop(&mut self) {
        self.registry
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.id);
    }
}

#[cfg(target_os = "android")]
impl DragCancelRegistry {
    fn register(&self, id: &str) -> std::sync::Arc<std::sync::atomic::AtomicBool> {
        let flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        self.active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.to_owned(), flag.clone());
        flag
    }

    pub fn cancel(&self, id: &str) -> bool {
        let found = self
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id);
        if let Some(flag) = found {
            flag.store(true, Ordering::Relaxed);
            true
        } else {
            false
        }
    }
}

#[cfg(target_os = "android")]
#[tauri::command]
pub fn api_cancel_drag(cancels: State<'_, DragCancelRegistry>, cancel_id: String) -> bool {
    cancels.cancel(&cancel_id)
}

/// Puts the server file at `dir/name` for a drag. A file on the server can be overwritten, so this
/// asks every time, and receives the body only when it differs from the file which is already there.
/// Without an answer from the server, the file which is already there is used.
#[cfg(any(target_os = "android", test))]
async fn fetch_drag(
    client: &RestClient,
    path: &str,
    dir: &Path,
    name: &str,
    cancelled: Option<&std::sync::atomic::AtomicBool>,
) -> Result<PathBuf, ReadFailure> {
    let dest = dir.join(name);
    // The name and the version of the file at `dest`. Beside the folder, so no file name collides
    let tag_file = dir.with_extension("etag");
    let saved = fs::read_to_string(&tag_file).ok();
    let known = saved
        .as_deref()
        .and_then(|saved| saved.split_once('\n'))
        .filter(|(saved_name, _)| *saved_name == name && dest.is_file())
        .map(|(_, tag)| tag);
    let mut download = match client.download_unless(path, known).await {
        Ok(Some(download)) => download,
        Ok(None) => return Ok(dest),
        // No status: the server was not reached
        Err(failure) if failure.status.is_none() && dest.is_file() => return Ok(dest),
        Err(failure) => return Err(failure),
    };
    if cancelled.is_some_and(|c| c.load(Ordering::Relaxed)) {
        return Err(fail("aborted", "取り消しました"));
    }
    if download.len().is_some_and(|len| len > MAX_DRAG_BYTES) {
        return Err(fail("too_large", "大きすぎるためドラッグできません"));
    }
    fs::create_dir_all(dir).map_err(|err| io_failure(&err))?;
    let (tmp, mut file) = reserve(dir, "drag.part")?;
    let streamed = stream_to_bounded_cancellable(
        &mut download,
        &mut file,
        MAX_DRAG_BYTES,
        "大きすぎるためドラッグできません",
        cancelled,
    )
    .await;
    drop(file);
    if let Err(err) = streamed {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    // The saved version must never stand for a content which the file does not hold
    let _ = fs::remove_file(&tag_file);
    if let Err(err) = fs::rename(&tmp, &dest) {
        let _ = fs::remove_file(&tmp);
        return Err(io_failure(&err));
    }
    if let Some(tag) = download.etag() {
        let _ = fs::write(&tag_file, format!("{name}\n{tag}"));
    }
    Ok(dest)
}

/// Download a server file into `app_cache_dir/dnd-out/` for Android cross-app drag-and-drop.
#[cfg(target_os = "android")]
#[tauri::command]
pub async fn api_prepare_drag(
    app: AppHandle<Wry>,
    cancels: State<'_, DragCancelRegistry>,
    args: PrepareDragArgs,
) -> Result<PreparedDrag, ReadFailure> {
    use tauri::Manager;
    if !is_download_path(&args.path) {
        return Err(ReadFailure::invalid_request("取得できないパスです"));
    }
    let name = truncate_utf8_bytes_keeping_ext(&sanitize_name(&args.name), MAX_NAME_BYTES);
    let mime = mime_for(&name).to_owned();
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|_| fail("io", "保存できませんでした"))?
        .join("dnd-out")
        .join(drag_cache_key(&args.server, &args.path));
    let cancel_entry = args.cancel_id.as_deref().filter(|s| !s.is_empty()).map(|id| {
        let flag = cancels.register(id);
        let guard = DragCancelGuard {
            registry: &cancels,
            id: id.to_owned(),
        };
        (flag, guard)
    });
    let cancel_flag = cancel_entry.as_ref().map(|(f, _)| f.as_ref());

    let client = client(&args.server, args.dev_user.as_deref())?;
    let dest = fetch_drag(&client, &args.path, &dir, &name, cancel_flag).await?;
    Ok(PreparedDrag {
        path: dest.to_string_lossy().into_owned(),
        name,
        mime,
    })
}

#[tauri::command]
pub async fn api_download_open(
    app: AppHandle<Wry>,
    registry: State<'_, DownloadRegistry>,
    args: OpenArgs,
) -> Result<(), ReadFailure> {
    let found = {
        let items = registry.items.lock().unwrap_or_else(|e| e.into_inner());
        items
            .iter()
            .find(|(h, _)| *h == args.handle)
            .map(|(_, s)| open_target(s))
    };
    let target = found.ok_or_else(|| {
        fail(
            "not_found",
            "ファイルが見つかりません",
        )
    })?;
    open_saved(&app, target).await
}

enum OpenTarget {
    #[cfg(not(target_os = "android"))]
    Path(PathBuf),
    #[cfg(target_os = "android")]
    Uri { uri: String, mime: String },
}

fn open_target(saved: &Saved) -> OpenTarget {
    match saved {
        #[cfg(not(target_os = "android"))]
        Saved::Path(path) => OpenTarget::Path(path.clone()),
        #[cfg(target_os = "android")]
        Saved::Uri { uri, mime } => OpenTarget::Uri {
            uri: uri.clone(),
            mime: mime.clone(),
        },
    }
}
#[cfg(target_os = "android")]
mod android;
#[cfg(not(target_os = "android"))]
mod desktop;

#[cfg(target_os = "android")]
use android::{open_saved, save};
#[cfg(not(target_os = "android"))]
use desktop::{open_saved, save};

#[cfg(test)]
mod tests;
