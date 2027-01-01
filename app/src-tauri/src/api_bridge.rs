//! GUI の REST を Rust 側で行う IPC。
//!
//! 任意のパスは受け取らない。コマンドごとに決まったパスだけを行う。
//! 成功は JSON の値をそのまま返し（再シリアライズしない）、失敗は `{ status?, code, message }`。
//! 書込は自動リトライしない（`RestClient` の書込用クライアントは接続を再利用しない）。
//! 本体は Tauri に依存しない関数（`read_*` / `write_*` など）にあり、テストはそちらを呼ぶ。

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::str::FromStr;
use std::sync::{Arc, LazyLock, Mutex};

use base64::Engine;
use disnans_client_core::{
    MessageSearchQuery, MessagesQuery, Probe, ReadFailure, RestClient, ServerUrl,
    UploadAbortHandle, UploadAbortRegistration, messages_path, search_path, session_path,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::ipc::{Channel, InvokeBody, JavaScriptChannelId, Request};

/// 全コマンドに共通の接続先。`server` は GUI の正規化済み URL。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Base {
    pub server: String,
    #[serde(default)]
    pub dev_user: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MessagesArgs {
    pub server: String,
    #[serde(default)]
    pub dev_user: Option<String>,
    #[serde(default)]
    pub before: Option<String>,
    #[serde(default)]
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SearchArgs {
    pub server: String,
    #[serde(default)]
    pub dev_user: Option<String>,
    #[serde(default)]
    pub q: Option<String>,
    #[serde(default)]
    pub before: Option<String>,
    #[serde(default)]
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IdArgs {
    pub server: String,
    #[serde(default)]
    pub dev_user: Option<String>,
    pub id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BodyArgs {
    pub server: String,
    #[serde(default)]
    pub dev_user: Option<String>,
    pub body: Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IdBodyArgs {
    pub server: String,
    #[serde(default)]
    pub dev_user: Option<String>,
    pub id: String,
    pub body: Value,
}

/// バイト列は raw body、このフィールドは `x-disnans-args` ヘッダー（PUT /api/me/avatar）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AvatarArgs {
    pub server: String,
    #[serde(default)]
    pub dev_user: Option<String>,
    pub file_name: String,
    #[serde(default)]
    pub mime: Option<String>,
}

/// raw body は `parts` の順に連結したもの（POST /api/plugins）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreatePluginArgs {
    pub server: String,
    #[serde(default)]
    pub dev_user: Option<String>,
    pub visibility: String,
    pub parts: Vec<PluginPartArgs>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PluginPartArgs {
    pub name: String,
    pub size: usize,
}

/// raw body の書込で使うヘッダー（値は `encodeURIComponent(JSON.stringify(args))`）。
pub const ARGS_HEADER: &str = "x-disnans-args";

/// 無い・壊れている・未知のフィールドがある → `invalid_request`（通信はしない）。
pub fn decode_header_args<T: DeserializeOwned>(
    headers: &tauri::http::HeaderMap,
) -> Result<T, ReadFailure> {
    let raw = headers
        .get(ARGS_HEADER)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| ReadFailure::invalid_request("引数のヘッダーがありません"))?;
    let json = percent_decode(raw)
        .ok_or_else(|| ReadFailure::invalid_request("引数のヘッダーが読めません"))?;
    serde_json::from_str(&json)
        .map_err(|_| ReadFailure::invalid_request("引数のヘッダーが読めません"))
}

/// `%XX` だけを戻す（`+` は空白にしない。`encodeURIComponent` は `+` を `%2B` にする）。
pub fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes.get(i + 1..i + 3)?;
            let hex = std::str::from_utf8(hex).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UploadArgs {
    pub server: String,
    #[serde(default)]
    pub dev_user: Option<String>,
    pub upload_id: String,
    pub file_name: String,
    #[serde(default)]
    pub mime: Option<String>,
    /// The same for every try of one file, so that the server stores it once
    #[serde(default)]
    pub client_id: Option<String>,
    /// `Channel` の `toJSON()` の値（`__CHANNEL__:N`）
    pub on_progress: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UploadAbortArgs {
    pub upload_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct UploadItem {
    pub kind: &'static str,
    pub loaded: u64,
    pub total: u64,
}

/// 進行中のアップロードの中止の管理。`start` の前に `abort` が届いたら、その ID は開始せず中止にする。
#[derive(Default)]
pub struct UploadRegistry {
    state: Mutex<UploadState>,
}

#[derive(Default)]
struct UploadState {
    active: HashMap<String, UploadAbortHandle>,
    /// 開始より先に届いた中止
    cancelled: HashSet<String>,
}

/// 開始より先の中止を覚えておく上限（超えたら古いものは忘れる）。
const MAX_EARLY_ABORTS: usize = 1024;

impl UploadRegistry {
    fn lock(&self) -> std::sync::MutexGuard<'_, UploadState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 使用中の ID なら `invalid_request`。先に中止されていれば `aborted`。
    pub fn start(&self, id: &str) -> Result<UploadAbortRegistration, ReadFailure> {
        let mut state = self.lock();
        if state.cancelled.remove(id) {
            return Err(ReadFailure::aborted());
        }
        if state.active.contains_key(id) {
            return Err(ReadFailure::invalid_request("uploadId が使われています"));
        }
        let (handle, registration) = UploadAbortHandle::new_pair();
        state.active.insert(id.to_owned(), handle);
        Ok(registration)
    }

    pub fn finish(&self, id: &str) {
        self.lock().active.remove(id);
    }

    pub fn abort(&self, id: &str) {
        let mut state = self.lock();
        if let Some(handle) = state.active.get(id) {
            handle.abort();
            return;
        }
        if state.cancelled.len() >= MAX_EARLY_ABORTS {
            state.cancelled.clear();
        }
        state.cancelled.insert(id.to_owned());
    }
}

static UPLOADS: LazyLock<UploadRegistry> = LazyLock::new(UploadRegistry::default);

/// 登録を必ず外す（future が途中で捨てられた場合も）。
struct ActiveUpload<'a> {
    registry: &'a UploadRegistry,
    id: &'a str,
}

impl Drop for ActiveUpload<'_> {
    fn drop(&mut self) {
        self.registry.finish(self.id);
    }
}

/// `progress(loaded, total)` を送信のたびに呼ぶ。
pub async fn upload_file_raw(
    args: &UploadArgs,
    data: Arc<Vec<u8>>,
    progress: Arc<dyn Fn(u64, u64) + Send + Sync>,
    registry: &UploadRegistry,
) -> Result<Value, ReadFailure> {
    let client = client(&args.server, args.dev_user.as_deref())?;
    let abort = registry.start(&args.upload_id)?;
    let _active = ActiveUpload {
        registry,
        id: &args.upload_id,
    };
    let mime = args.mime.as_deref().unwrap_or("application/octet-stream");
    client
        .upload_file(
            data,
            &args.file_name,
            mime,
            args.client_id.as_deref(),
            progress,
            abort,
        )
        .await
}

/// バイト列の本体。デスクトップは raw body（借りる）。Android は Tauri の IPC が raw body を渡せない
/// （`InvokeBody::Raw` は無く、常に JSON）ので、base64 の文字列（JSON の値）を受ける。それ以外は `invalid_request`。
pub fn raw_body(body: &InvokeBody) -> Result<Cow<'_, [u8]>, ReadFailure> {
    match body {
        InvokeBody::Raw(bytes) => Ok(Cow::Borrowed(bytes.as_slice())),
        InvokeBody::Json(Value::String(text)) => base64::engine::general_purpose::STANDARD
            .decode(text)
            .map(Cow::Owned)
            .map_err(|_| ReadFailure::invalid_request("バイト列（base64）が不正です")),
        InvokeBody::Json(_) => Err(ReadFailure::invalid_request("バイト列の本体が必要です")),
    }
}

fn client(server: &str, dev_user: Option<&str>) -> Result<RestClient, ReadFailure> {
    let url = ServerUrl::parse(server)
        .map_err(|_| ReadFailure::invalid_request("サーバー URL が不正です"))?;
    RestClient::new(url, dev_user).map_err(ReadFailure::from)
}

async fn read(server: &str, dev_user: Option<&str>, path: &str) -> Result<Value, ReadFailure> {
    client(server, dev_user)?.get_value(path).await
}

pub async fn read_me(args: &Base) -> Result<Value, ReadFailure> {
    read(&args.server, args.dev_user.as_deref(), "/api/me").await
}

pub async fn read_users(args: &Base) -> Result<Value, ReadFailure> {
    read(&args.server, args.dev_user.as_deref(), "/api/users").await
}

pub async fn read_prefs(args: &Base) -> Result<Value, ReadFailure> {
    read(&args.server, args.dev_user.as_deref(), "/api/me/prefs").await
}

pub async fn read_messages(args: &MessagesArgs) -> Result<Value, ReadFailure> {
    let path = messages_path(&MessagesQuery {
        before: args.before.clone(),
        limit: args.limit,
    });
    read(&args.server, args.dev_user.as_deref(), &path).await
}

pub async fn read_search_messages(args: &SearchArgs) -> Result<Value, ReadFailure> {
    let path = search_path(&MessageSearchQuery {
        q: args.q.clone(),
        before: args.before.clone(),
        limit: args.limit,
    });
    read(&args.server, args.dev_user.as_deref(), &path).await
}

pub async fn read_read_markers(args: &Base) -> Result<Value, ReadFailure> {
    read(&args.server, args.dev_user.as_deref(), "/api/me/read").await
}

pub async fn read_plugins(args: &Base) -> Result<Value, ReadFailure> {
    read(&args.server, args.dev_user.as_deref(), "/api/plugins").await
}

pub async fn read_session(args: &IdArgs) -> Result<Value, ReadFailure> {
    read(
        &args.server,
        args.dev_user.as_deref(),
        &session_path(&args.id),
    )
    .await
}

pub async fn update_me(args: &BodyArgs) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .update_me(&args.body)
        .await
}

pub async fn clear_avatar(args: &Base) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .clear_avatar()
        .await
}

pub async fn set_prefs(args: &BodyArgs) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .set_prefs(&args.body)
        .await
}

pub async fn mark_read(args: &BodyArgs) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .mark_read(&args.body)
        .await
}

pub async fn update_session(args: &IdBodyArgs) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .update_session(&args.id, &args.body)
        .await
}

/// Takes back the send whose `client_id` is `args.id`.
pub async fn cancel_send(args: &IdArgs) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .cancel_send(&args.id)
        .await
}

pub async fn delete_plugin(args: &IdArgs) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .delete_plugin(&args.id)
        .await
}

pub async fn sample_notification(args: &Base) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .sample_notification()
        .await
}

pub async fn plugin_post_message(args: &IdBodyArgs) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .plugin_post_message(&args.id, &args.body)
        .await
}

pub async fn plugin_notify(args: &IdBodyArgs) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .plugin_notify(&args.id, &args.body)
        .await
}

pub async fn create_session(args: &BodyArgs) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .create_session(&args.body)
        .await
}

pub async fn set_avatar(args: &AvatarArgs, data: &[u8]) -> Result<Value, ReadFailure> {
    let mime = args.mime.as_deref().unwrap_or("application/octet-stream");
    client(&args.server, args.dev_user.as_deref())?
        .set_avatar(data, &args.file_name, mime)
        .await
}

/// `parts` の `size` の合計が本体の長さと一致しなければ `invalid_request`。
pub async fn create_plugin(args: &CreatePluginArgs, data: &[u8]) -> Result<Value, ReadFailure> {
    if args.visibility != "public" && args.visibility != "private" {
        return Err(ReadFailure::invalid_request(
            "visibility は public か private です",
        ));
    }
    let mut files = Vec::with_capacity(args.parts.len());
    let mut offset = 0usize;
    for part in &args.parts {
        let end = offset
            .checked_add(part.size)
            .ok_or_else(|| ReadFailure::invalid_request("parts の大きさが合いません"))?;
        if part.name.is_empty() || part.name.contains(['/', '\\']) {
            return Err(ReadFailure::invalid_request("ファイル名が不正です"));
        }
        files.push((part.name.clone(), offset..end));
        offset = end;
    }
    if offset != data.len() {
        return Err(ReadFailure::invalid_request(
            "parts の大きさが本体と合いません",
        ));
    }
    client(&args.server, args.dev_user.as_deref())?
        .create_plugin(&args.visibility, data, &files)
        .await
}

#[tauri::command]
pub async fn api_me(args: Base) -> Result<Value, ReadFailure> {
    read_me(&args).await
}

/// 接続できないときの、原因の手がかり
#[tauri::command]
pub async fn api_probe(args: Base) -> Result<Probe, ReadFailure> {
    Ok(client(&args.server, args.dev_user.as_deref())?
        .probe()
        .await)
}

#[tauri::command]
pub async fn api_users(args: Base) -> Result<Value, ReadFailure> {
    read_users(&args).await
}

/// 設定の応答: `raw`（サーバーの元のオブジェクト。書き戻しに使う。知らない項目も残す）と
/// `view`（core で正規化したもの。表示に使う）。GUI は表示を view から読み、保存は raw に変更を足して送る
fn prefs_response(raw: Value) -> Value {
    let view = disnans_client_core::view::settings::normalize_user_prefs(&raw);
    serde_json::json!({ "raw": raw, "view": view })
}

#[tauri::command]
pub async fn api_prefs(args: Base) -> Result<Value, ReadFailure> {
    read_prefs(&args).await.map(prefs_response)
}

#[tauri::command]
pub async fn api_messages(args: MessagesArgs) -> Result<Value, ReadFailure> {
    read_messages(&args).await.map(with_markdown)
}

#[tauri::command]
pub async fn api_search_messages(args: SearchArgs) -> Result<Value, ReadFailure> {
    read_search_messages(&args).await.map(with_markdown)
}

fn with_markdown(mut messages: Value) -> Value {
    disnans_client_core::view::markdown::add_to_messages(&mut messages);
    messages
}

#[tauri::command]
pub async fn api_read_markers(args: Base) -> Result<Value, ReadFailure> {
    read_read_markers(&args).await
}

#[tauri::command]
pub async fn api_plugins(args: Base) -> Result<Value, ReadFailure> {
    read_plugins(&args).await
}

#[tauri::command]
pub async fn api_session(args: IdArgs) -> Result<Value, ReadFailure> {
    read_session(&args).await
}

#[tauri::command]
pub async fn api_upload_file(
    webview: tauri::Webview,
    request: Request<'_>,
) -> Result<Value, ReadFailure> {
    let args: UploadArgs = decode_header_args(request.headers())?;
    let channel: Channel<UploadItem> = JavaScriptChannelId::from_str(&args.on_progress)
        .map_err(|_| ReadFailure::invalid_request("進捗の送信先が不正です"))?
        .channel_on(webview);
    let data = Arc::new(raw_body(request.body())?.into_owned());
    let progress: Arc<dyn Fn(u64, u64) + Send + Sync> = Arc::new(move |loaded, total| {
        let _ = channel.send(UploadItem {
            kind: "progress",
            loaded,
            total,
        });
    });
    upload_file_raw(&args, data, progress, &UPLOADS).await
}

#[tauri::command]
pub fn api_upload_abort(args: UploadAbortArgs) -> Result<Value, ReadFailure> {
    UPLOADS.abort(&args.upload_id);
    Ok(Value::Null)
}

#[tauri::command]
pub async fn api_update_me(args: BodyArgs) -> Result<Value, ReadFailure> {
    update_me(&args).await
}

#[tauri::command]
pub async fn api_clear_avatar(args: Base) -> Result<Value, ReadFailure> {
    clear_avatar(&args).await
}

#[tauri::command]
pub async fn api_set_prefs(args: BodyArgs) -> Result<Value, ReadFailure> {
    set_prefs(&args).await.map(prefs_response)
}

#[tauri::command]
pub async fn api_mark_read(args: BodyArgs) -> Result<Value, ReadFailure> {
    mark_read(&args).await
}

#[tauri::command]
pub async fn api_update_session(args: IdBodyArgs) -> Result<Value, ReadFailure> {
    update_session(&args).await
}

#[tauri::command]
pub async fn api_cancel_send(args: IdArgs) -> Result<Value, ReadFailure> {
    cancel_send(&args).await
}

#[tauri::command]
pub async fn api_delete_plugin(args: IdArgs) -> Result<Value, ReadFailure> {
    delete_plugin(&args).await
}

#[tauri::command]
pub async fn api_sample_notification(args: Base) -> Result<Value, ReadFailure> {
    sample_notification(&args).await
}

#[tauri::command]
pub async fn api_plugin_post_message(args: IdBodyArgs) -> Result<Value, ReadFailure> {
    plugin_post_message(&args).await
}

#[tauri::command]
pub async fn api_plugin_notify(args: IdBodyArgs) -> Result<Value, ReadFailure> {
    plugin_notify(&args).await
}

#[tauri::command]
pub async fn api_create_session(args: BodyArgs) -> Result<Value, ReadFailure> {
    create_session(&args).await
}

#[tauri::command]
pub async fn api_set_avatar(request: Request<'_>) -> Result<Value, ReadFailure> {
    let args: AvatarArgs = decode_header_args(request.headers())?;
    let data = raw_body(request.body())?;
    set_avatar(&args, &data).await
}

#[tauri::command]
pub async fn api_create_plugin(request: Request<'_>) -> Result<Value, ReadFailure> {
    let args: CreatePluginArgs = decode_header_args(request.headers())?;
    let data = raw_body(request.body())?;
    create_plugin(&args, &data).await
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThisDevice {
    pub name: String,
    /// Pinohub の ID
    pub pinohub: Option<String>,
}

impl ThisDevice {
    /// 名前は Pinohub が持つ tailnet の名前（アプリでは付けない）。Pinohub が言わないとき（古い版など）は、
    /// `fallback`。
    pub fn new(name: String, id: String, fallback: impl FnOnce() -> String) -> Self {
        Self {
            name: Some(name)
                .filter(|n| !n.is_empty())
                .unwrap_or_else(fallback),
            pinohub: Some(id).filter(|id| !id.is_empty()),
        }
    }
}

fn this_device(app: &tauri::AppHandle) -> ThisDevice {
    let server = tauri_plugin_pinohub::get_server(app).unwrap_or_default();
    // Pinohub が答えないときに、最後に聞いた名前を使えるように残す
    if !server.device_name.is_empty() {
        crate::client_storage::keep_device_name(&server.device_name);
    }
    ThisDevice::new(server.device_name, server.device_id, || {
        crate::client_storage::saved_device_name().unwrap_or_else(|| os_name().to_owned())
    })
}

fn os_name() -> &'static str {
    match disnans_client_core::host_os() {
        "windows" => "Windows",
        "linux" => "Linux",
        "android" => "Android",
        "ios" => "iOS",
        _ => "このデバイス",
    }
}

/// `saved` が false は「まだ設定が無い」（またはデバイスが未登録）。`prefs` は正規化済み。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevicePrefsView {
    pub prefs: Value,
    pub updated_at: Option<i64>,
    pub saved: bool,
}

fn device_prefs_view(value: &Value, saved: bool) -> DevicePrefsView {
    DevicePrefsView {
        prefs: disnans_client_core::view::settings::normalize_device_prefs(
            value.get("prefs").unwrap_or(&Value::Null),
        ),
        updated_at: value.get("updated_at").and_then(Value::as_i64),
        saved,
    }
}

pub async fn device_register(args: &IdArgs, device: &ThisDevice) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .put_device(&args.id, &device.name, device.pinohub.as_deref())
        .await
}

/// 設定が無い（404）ときは既定の値を `saved: false` で返す。
pub async fn device_prefs_read(args: &IdArgs) -> Result<DevicePrefsView, ReadFailure> {
    let client = client(&args.server, args.dev_user.as_deref())?;
    match client.get_device_prefs(&args.id).await {
        Ok(value) => Ok(device_prefs_view(&value, true)),
        Err(e) if e.status == Some(404) => Ok(device_prefs_view(&Value::Null, false)),
        Err(e) => Err(e),
    }
}

pub async fn device_prefs_write(args: &IdBodyArgs) -> Result<DevicePrefsView, ReadFailure> {
    let prefs = disnans_client_core::view::settings::normalize_device_prefs(&args.body);
    let value = client(&args.server, args.dev_user.as_deref())?
        .put_device_prefs(&args.id, &prefs)
        .await?;
    Ok(device_prefs_view(&value, true))
}

pub async fn device_list(args: &Base) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .list_devices()
        .await
}

pub async fn device_delete(args: &IdArgs) -> Result<Value, ReadFailure> {
    client(&args.server, args.dev_user.as_deref())?
        .delete_device(&args.id)
        .await
}

#[tauri::command]
pub fn api_markdown_tree(body: String) -> Value {
    disnans_client_core::view::markdown::blocks_value(&body)
}

#[tauri::command]
pub async fn api_device_register(
    app: tauri::AppHandle,
    args: IdArgs,
) -> Result<Value, ReadFailure> {
    // Pinohub への問い合わせは応答を待つので、非同期のスレッドを塞がないようにする
    let device = tauri::async_runtime::spawn_blocking(move || this_device(&app))
        .await
        .map_err(|e| ReadFailure {
            status: None,
            code: "internal".into(),
            message: e.to_string(),
        })?;
    device_register(&args, &device).await
}

#[tauri::command]
pub async fn api_device_prefs_read(args: IdArgs) -> Result<DevicePrefsView, ReadFailure> {
    device_prefs_read(&args).await
}

#[tauri::command]
pub async fn api_device_prefs_write(args: IdBodyArgs) -> Result<DevicePrefsView, ReadFailure> {
    device_prefs_write(&args).await
}

#[tauri::command]
pub async fn api_devices_list(args: Base) -> Result<Value, ReadFailure> {
    device_list(&args).await
}

#[tauri::command]
pub async fn api_device_delete(args: IdArgs) -> Result<Value, ReadFailure> {
    device_delete(&args).await
}

#[cfg(test)]
mod tests;
