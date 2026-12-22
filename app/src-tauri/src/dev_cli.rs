//! The app side of `disnans dev` (screenshot, mobile, dom, eval). The local IPC server is
//! `disnans_client_core::dev_ipc`.
//!
//! `dev eval` can do anything the user can do in the app, so the switch is off by default, is
//! never saved, and turning it on needs a native confirmation that no plugin, page or message can
//! click (or the `DISNANS_DEV_CLI=1` environment variable at launch). None of the four
//! operations is a Tauri command: only the local socket or pipe reaches them.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use disnans_client_core::dev_ipc::{
    acquire_running_lock, new_secret, running_lock_path, DevPayload, DevRequest, DevResponse,
    DevServer, DomMode, DomResult, DISNANS_APP_ID, DOM_TIMEOUT,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::menu::CheckMenuItem;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::sync::oneshot;

use crate::{dev_eval, dev_mobile, dev_screenshot};

pub const ENV_VAR: &str = "DISNANS_DEV_CLI";
/// Same values as in src/lib/devCliBridge.ts.
pub const STATE_EVENT: &str = "dev-cli:state-changed";
pub const DOM_EVENT: &str = "dev-cli:dom-request";
pub const TRAY_ITEM_ID: &str = "tray-dev-cli";
pub const LABEL: &str = "開発者 CLI";
const CONFIRM_TEXT: &str = "開発者 CLI を有効にすると、このデバイスであなたが実行する他のプログラムが、Disnans を自由に操作し、内容を読めるようになります（メッセージの送信や、保存している情報の読み取りもできます）。\n\nアプリを終了すると自動でオフに戻ります。有効にしますか？";

/// A protocol error code and its message.
pub type Failure = (&'static str, String);

pub fn internal(message: impl ToString) -> Failure {
    ("internal_error", message.to_string())
}

fn env_value_enables(value: &str) -> bool {
    let value = value.trim();
    value == "1" || value.eq_ignore_ascii_case("true")
}

fn is_env_enabled() -> bool {
    std::env::var(ENV_VAR).is_ok_and(|v| env_value_enables(&v))
}

pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Requests waiting for the WebView's answer: ID to (nonce, receiver).
#[derive(Default)]
pub struct Pending(Mutex<HashMap<String, (String, oneshot::Sender<Value>)>>);

/// The secrets the WebView must send back with its answer.
pub struct Ticket {
    pub id: String,
    pub nonce: String,
    pub answer: oneshot::Receiver<Value>,
}

impl Pending {
    pub fn register(&self) -> Result<Ticket, Failure> {
        let id = new_secret().map_err(internal)?;
        let nonce = new_secret().map_err(internal)?;
        let (tx, answer) = oneshot::channel();
        lock(&self.0).insert(id.clone(), (nonce.clone(), tx));
        Ok(Ticket { id, nonce, answer })
    }

    pub fn remove(&self, id: &str) {
        lock(&self.0).remove(id);
    }

    /// Consumes the request. False for an unknown ID or a wrong nonce.
    fn submit(&self, id: &str, nonce: &str, payload: Value) -> bool {
        let mut pending = lock(&self.0);
        if pending
            .get(id)
            .is_none_or(|(expected, _)| expected != nonce)
        {
            return false;
        }
        pending
            .remove(id)
            .is_some_and(|(_, tx)| tx.send(payload).is_ok())
    }

    fn clear(&self) {
        lock(&self.0).clear();
    }
}

#[derive(Default)]
pub struct DevCliState {
    server: Mutex<Option<DevServer>>,
    pub pending: Pending,
    pub mobile: dev_mobile::Mobile,
    /// Keeps enabling and disabling from overlapping.
    lifecycle: tokio::sync::Mutex<()>,
    /// A confirmation dialog is open.
    confirming: AtomicBool,
    tray_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    /// Says "the app is running" to the CLI, until exit.
    running_lock: Mutex<Option<std::fs::File>>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevCliStatus {
    pub enabled: bool,
    pub env_enabled: bool,
    pub mobile: bool,
}

/// What the WebView answers to a DOM request (src/lib/devDom.ts).
#[derive(Debug, Deserialize)]
struct DomAnswer {
    ok: bool,
    result: Option<DomResult>,
    code: Option<String>,
    message: Option<String>,
}

fn dom_response(selector: &str, answer: Value) -> DevResponse {
    let Ok(answer) = serde_json::from_value::<DomAnswer>(answer) else {
        return DevResponse::err("internal_error", "the window's answer is not valid");
    };
    match answer.result {
        Some(mut result) if answer.ok => {
            result.selector = selector.to_owned();
            DevResponse::success(DevPayload::Dom(result))
        }
        _ => DevResponse::err(
            answer.code.unwrap_or_else(|| "internal_error".to_owned()),
            answer.message.unwrap_or_default(),
        ),
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DomEvent {
    request_id: String,
    nonce: String,
    selector: String,
    mode: DomMode,
    all: bool,
    max_depth: Option<usize>,
    max_bytes: usize,
    limit: usize,
}

pub fn main_window(app: &AppHandle) -> Result<WebviewWindow, Failure> {
    app.get_webview_window("main")
        .ok_or_else(|| internal("no main window"))
}

async fn dom(app: &AppHandle, event: DomEvent, answer: oneshot::Receiver<Value>) -> DevResponse {
    let (id, selector) = (event.request_id.clone(), event.selector.clone());
    let state = app.state::<DevCliState>();
    let pending = &state.pending;
    let sent = main_window(app).and_then(|window| {
        window
            .emit_to(window.label(), DOM_EVENT, event)
            .map_err(internal)
    });
    if let Err((code, message)) = sent {
        pending.remove(&id);
        return DevResponse::err(code, message);
    }
    match tokio::time::timeout(DOM_TIMEOUT, answer).await {
        Ok(Ok(answer)) => dom_response(&selector, answer),
        _ => {
            pending.remove(&id);
            DevResponse::err("timeout", "the window did not answer")
        }
    }
}

async fn handle(app: AppHandle, request: DevRequest) -> DevResponse {
    let state = app.state::<DevCliState>();
    let done = |result: Result<DevPayload, Failure>| match result {
        Ok(payload) => DevResponse::success(payload),
        Err((code, message)) => DevResponse::err(code, message),
    };
    match request {
        DevRequest::Dom {
            selector,
            mode,
            all,
            max_depth,
            max_bytes,
            limit,
        } => match state.pending.register() {
            Ok(ticket) => {
                let event = DomEvent {
                    request_id: ticket.id,
                    nonce: ticket.nonce,
                    selector,
                    mode,
                    all,
                    max_depth,
                    max_bytes,
                    limit,
                };
                dom(&app, event, ticket.answer).await
            }
            Err((code, message)) => DevResponse::err(code, message),
        },
        DevRequest::Screenshot => done(
            match main_window(&app) {
                Ok(window) => dev_screenshot::capture(&window).await,
                Err(e) => Err(e),
            }
            .map(DevPayload::Screenshot),
        ),
        DevRequest::Mobile { action } => {
            done(state.mobile.run(&app, action).await.map(DevPayload::Mobile))
        }
        DevRequest::Eval { code, timeout_ms } => dev_eval::run(&app, &code, timeout_ms).await,
    }
}

/// Shows on the window title, the tray and the settings whether the switch is on.
fn sync_ui(app: &AppHandle) {
    let state = app.state::<DevCliState>();
    let enabled = state.is_enabled();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_title(if enabled { "Disnans [DEV]" } else { "Disnans" });
    }
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(if enabled {
            "Disnans (開発者 CLI 有効)"
        } else {
            "Disnans"
        }));
    }
    // Cloned first: set_checked waits for the main thread, which may want the lock
    let item = lock(&state.tray_item).clone();
    if let Some(item) = item {
        let _ = item.set_checked(enabled);
    }
    let _ = app.emit(STATE_EVENT, serde_json::json!({ "enabled": enabled }));
}

async fn confirm(app: &AppHandle) -> bool {
    let (tx, rx) = oneshot::channel();
    // The callback form: a blocking call could deadlock the GTK / Win32 UI thread
    app.dialog()
        .message(CONFIRM_TEXT)
        .title(LABEL)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "有効にする".to_owned(),
            "キャンセル".to_owned(),
        ))
        .show(move |approved| {
            let _ = tx.send(approved);
        });
    rx.await.unwrap_or(false)
}

impl DevCliState {
    pub fn is_enabled(&self) -> bool {
        lock(&self.server).is_some()
    }

    fn status(&self) -> DevCliStatus {
        DevCliStatus {
            enabled: self.is_enabled(),
            env_enabled: is_env_enabled(),
            mobile: self.mobile.is_active(),
        }
    }

    pub fn set_tray_item(&self, item: CheckMenuItem<tauri::Wry>) {
        *lock(&self.tray_item) = Some(item);
    }

    /// Listens without asking. Only for a confirmed request or the environment variable.
    async fn start(&self, app: &AppHandle) -> Result<(), String> {
        let _lifecycle = self.lifecycle.lock().await;
        if !self.is_enabled() {
            let handle_app = app.clone();
            let server = DevServer::bind(DISNANS_APP_ID, move |request| {
                Box::pin(handle(handle_app.clone(), request))
            })
            .await
            .map_err(|e| e.to_string())?;
            *lock(&self.server) = Some(server);
        }
        sync_ui(app);
        Ok(())
    }

    /// Asks the user with a native dialog, and listens only when they agree.
    async fn enable_confirmed(&self, app: &AppHandle) -> Result<(), String> {
        if self.is_enabled() {
            return Ok(());
        }
        if self.confirming.swap(true, Ordering::SeqCst) {
            return Err("確認のダイアログを表示中です".to_owned());
        }
        let approved = confirm(app).await;
        self.confirming.store(false, Ordering::SeqCst);
        if approved {
            self.start(app).await?;
        }
        Ok(())
    }

    async fn disable(&self, app: &AppHandle) {
        let _lifecycle = self.lifecycle.lock().await;
        let server = lock(&self.server).take();
        if let Some(server) = server {
            server.close().await;
        }
        self.pending.clear();
        self.mobile.restore(app).await;
        sync_ui(app);
    }

    /// Stops listening without waiting (the app exits).
    pub fn shutdown(&self) {
        let server = lock(&self.server).take();
        if let Some(mut server) = server {
            server.shutdown();
        }
        self.pending.clear();
    }
}

/// Called from `setup`: says that the app runs, and listens if the environment asks for it.
pub fn init(app: &AppHandle) {
    let state = app.state::<DevCliState>();
    match running_lock_path(DISNANS_APP_ID)
        .map_err(|e| e.to_string())
        .and_then(|path| acquire_running_lock(&path).map_err(|e| e.to_string()))
    {
        Ok(file) => *lock(&state.running_lock) = Some(file),
        Err(e) => eprintln!("dev cli: cannot take the running lock: {e}"),
    }
    if is_env_enabled() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = app.state::<DevCliState>().start(&app).await {
                eprintln!("dev cli: failed to start: {e}");
            }
        });
    }
}

/// The tray's check item. It confirms too: a script of the page can replace the tray menu with a
/// look-alike that has the same item ID, so a menu event alone does not prove the user's intent.
pub fn toggle_from_tray(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<DevCliState>();
        if state.is_enabled() {
            state.disable(&app).await;
        } else if let Err(e) = state.enable_confirmed(&app).await {
            eprintln!("dev cli: failed to start: {e}");
        }
        // A click toggles the check mark by itself; put the real state back
        sync_ui(&app);
    });
}

/// Exits after putting the desktop window back, so that the mobile size is not remembered.
pub fn quit(app: &AppHandle, code: i32) {
    if !app.state::<DevCliState>().mobile.is_active() {
        app.exit(code);
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        app.state::<DevCliState>().mobile.restore(&app).await;
        app.exit(code);
    });
}

/// `RunEvent::ExitRequested`, which comes before the window state is saved.
pub fn on_exit_requested(app: &AppHandle, code: Option<i32>, api: &tauri::ExitRequestApi) {
    let state = app.state::<DevCliState>();
    if !state.mobile.is_active() {
        return;
    }
    if code == Some(tauri::RESTART_EXIT_CODE) {
        // A restart cannot be delayed
        state.mobile.restore_now(app);
    } else {
        api.prevent_exit();
        quit(app, code.unwrap_or(0));
    }
}

#[tauri::command]
pub fn dev_cli_status(state: State<'_, DevCliState>) -> DevCliStatus {
    state.status()
}

/// Turning on shows the native confirmation; turning off takes effect at once.
#[tauri::command]
pub async fn dev_cli_set_enabled(
    app: AppHandle,
    state: State<'_, DevCliState>,
    enabled: bool,
) -> Result<DevCliStatus, String> {
    if enabled {
        state.enable_confirmed(&app).await?;
    } else {
        state.disable(&app).await;
    }
    Ok(state.status())
}

/// The WebView's answer. It must carry the one-time ID and nonce of a waiting request.
#[tauri::command]
pub fn dev_cli_submit_result(
    state: State<'_, DevCliState>,
    request_id: String,
    nonce: String,
    payload: Value,
) -> Result<(), String> {
    if state.is_enabled() && state.pending.submit(&request_id, &nonce, payload) {
        Ok(())
    } else {
        Err("no such request".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_1_and_true_enable_by_environment() {
        for on in ["1", "true", "TRUE", " True "] {
            assert!(env_value_enables(on), "{on}");
        }
        for off in ["", "0", "false", "yes", "on", "11"] {
            assert!(!env_value_enables(off), "{off}");
        }
    }

    #[test]
    fn is_disabled_by_default() {
        let state = DevCliState::default();
        assert!(!state.is_enabled());
        assert!(!state.mobile.is_active());
    }

    #[test]
    fn an_answer_needs_the_id_and_the_nonce_and_counts_once() {
        let pending = Pending::default();
        let mut ticket = pending.register().unwrap();
        assert_ne!(ticket.id, ticket.nonce);
        assert!(!pending.submit("unknown", &ticket.nonce, Value::Null));
        assert!(!pending.submit(&ticket.id, "wrong", Value::Null));
        assert!(ticket.answer.try_recv().is_err());
        assert!(pending.submit(&ticket.id, &ticket.nonce, serde_json::json!(1)));
        assert_eq!(ticket.answer.try_recv().unwrap(), 1);
        assert!(!pending.submit(&ticket.id, &ticket.nonce, Value::Null));
    }

    #[test]
    fn shutdown_drops_pending_requests() {
        let state = DevCliState::default();
        let mut ticket = state.pending.register().unwrap();
        state.shutdown();
        assert!(matches!(
            ticket.answer.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        ));
    }

    #[test]
    fn converts_the_dom_answer() {
        let answer = serde_json::json!({"ok": true, "result": {
            "total": 3, "returned": 1, "truncated": false, "truncated_bytes": false,
            "truncated_depth": false, "matches": [{"present": true, "value": "<p></p>"}]
        }});
        let DevPayload::Dom(result) = dom_response("p", answer).into_result().unwrap() else {
            panic!("not dom");
        };
        assert_eq!((result.selector.as_str(), result.total), ("p", 3));
        let failed = dom_response(
            "p",
            serde_json::json!({"ok": false, "code": "no_match", "message": "p"}),
        );
        assert_eq!(failed.code.as_deref(), Some("no_match"));
    }
}
