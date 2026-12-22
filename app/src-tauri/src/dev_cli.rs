//! The app side of `disnans dev` (screenshot, mobile, dom, eval). The local IPC server is
//! `disnans_client_core::dev_ipc`.
//!
//! `dev eval` can do anything the user can do in the app, so the switch is off by default, is
//! never saved, and turning it on needs a native confirmation (or a debug build's opt-in
//! environment variable at launch). The four operations can only be requested over local IPC.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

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

#[cfg(debug_assertions)]
const ENV_VAR: &str = "DISNANS_DEV_CLI";
/// Same values as in src/lib/devCliBridge.ts.
pub const STATE_EVENT: &str = "dev-cli:state-changed";
pub const DOM_EVENT: &str = "dev-cli:dom-request";
pub const TRAY_ITEM_ID: &str = "tray-dev-cli";
pub const LABEL: &str = "開発者 CLI";
const CONFIRM_TEXT: &str = "開発者 CLI を有効にすると、このデバイスであなたが実行する他のプログラムが、Disnans を自由に操作し、内容を読めるようになります（メッセージの送信や、保存している情報の読み取りもできます）。\n\n結果はインストール済みのプラグインの影響を受けることがあります。始まった処理は、オフにしても続くことがあります。アプリを終了すると自動でオフに戻ります。有効にしますか？";

/// A protocol error code and its message.
pub type Failure = (&'static str, String);

pub fn internal(message: impl ToString) -> Failure {
    ("internal_error", message.to_string())
}

#[cfg(any(debug_assertions, test))]
fn env_value_enables(value: &str) -> bool {
    let value = value.trim();
    value == "1" || value.eq_ignore_ascii_case("true")
}

fn is_env_enabled() -> bool {
    #[cfg(debug_assertions)]
    {
        std::env::var(ENV_VAR).is_ok_and(|v| env_value_enables(&v))
    }
    #[cfg(not(debug_assertions))]
    {
        false
    }
}

pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The tray's check item. Kept apart from `DevCliState`: a menu type in the state would link the
/// menu library into the unit tests, which then do not load on Windows (no comctl32 v6 manifest).
pub struct TrayItem(pub CheckMenuItem<tauri::Wry>);

/// A session is never reactivated. Hold its gate across the final native hand-off.
#[derive(Clone, Default)]
pub struct Session(Arc<Mutex<bool>>);

impl Session {
    pub fn run<T>(&self, operation: impl FnOnce() -> Result<T, Failure>) -> Result<T, Failure> {
        let active = lock(&self.0);
        if !*active {
            return Err(("disabled", "the developer CLI is disabled".to_owned()));
        }
        operation()
    }

    fn activate(&self) {
        *lock(&self.0) = true;
    }
    fn cancel(&self) {
        *lock(&self.0) = false;
    }
}

struct PendingRequest {
    nonce: String,
    claimed: bool,
    tx: oneshot::Sender<Value>,
}

/// Requests waiting for the WebView's answer.
#[derive(Default)]
pub struct Pending(Mutex<HashMap<String, PendingRequest>>);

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
        lock(&self.0).insert(
            id.clone(),
            PendingRequest {
                nonce: nonce.clone(),
                claimed: false,
                tx,
            },
        );
        Ok(Ticket { id, nonce, answer })
    }

    pub fn remove(&self, id: &str) {
        lock(&self.0).remove(id);
    }

    /// Checks admission once, immediately before the renderer starts handling the request.
    fn claim(&self, id: &str, nonce: &str) -> bool {
        let mut all = lock(&self.0);
        let Some(request) = all.get_mut(id) else {
            return false;
        };
        if request.claimed || request.nonce != nonce {
            return false;
        }
        request.claimed = true;
        true
    }

    /// Consumes the claimed request. False for an unknown ID or a wrong nonce.
    fn submit(&self, id: &str, nonce: &str, payload: Value) -> bool {
        let mut pending = lock(&self.0);
        if pending
            .get(id)
            .is_none_or(|request| !request.claimed || request.nonce != nonce)
        {
            return false;
        }
        pending
            .remove(id)
            .is_some_and(|request| request.tx.send(payload).is_ok())
    }

    fn clear(&self) {
        lock(&self.0).clear();
    }
}

#[derive(Default)]
pub struct DevCliState {
    server: Mutex<Option<(Session, DevServer)>>,
    generation: AtomicU64,
    // 0: no exit request; 1: restoring before exit; 2: allow exit.
    exit_stage: AtomicU8,
    pub pending: Pending,
    pub mobile: dev_mobile::Mobile,
    /// Keeps enabling and disabling from overlapping.
    lifecycle: tokio::sync::Mutex<()>,
    /// A confirmation dialog is open.
    confirming: AtomicBool,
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
}

fn dom_response(answer: Value) -> DevResponse {
    let Ok(answer) = serde_json::from_value::<DomAnswer>(answer) else {
        return DevResponse::err("internal_error", "the window's answer is not valid");
    };
    match answer.result {
        Some(result) if answer.ok => DevResponse::success(DevPayload::Dom(result)),
        _ => match answer.code.as_deref() {
            Some("invalid_selector") => {
                DevResponse::err("invalid_selector", "invalid CSS selector")
            }
            Some("no_match") => DevResponse::err("no_match", "no matching element"),
            _ => DevResponse::err("internal_error", "the DOM could not be read"),
        },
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

fn same_origin(actual: &tauri::Url, expected: &tauri::Url) -> bool {
    actual.scheme() == expected.scheme()
        && actual.host_str() == expected.host_str()
        && actual.port_or_known_default() == expected.port_or_known_default()
        && actual.username().is_empty()
        && actual.password().is_none()
}

fn app_origin(window: &WebviewWindow) -> Result<tauri::Url, Failure> {
    let config = window.app_handle().config();
    let expected = if tauri::is_dev() {
        config.build.dev_url.as_ref()
    } else {
        None
    };
    let packaged = if cfg!(windows) {
        if config
            .app
            .windows
            .iter()
            .any(|w| w.label == "main" && w.use_https_scheme)
        {
            "https://tauri.localhost/"
        } else {
            "http://tauri.localhost/"
        }
    } else {
        "tauri://localhost/"
    };
    let expected = expected
        .cloned()
        .unwrap_or_else(|| tauri::Url::parse(packaged).expect("static app URL"));
    if window.label() == "main" && window.url().is_ok_and(|url| same_origin(&url, &expected)) {
        Ok(expected)
    } else {
        Err((
            "wrong_origin",
            "the main window is not displaying the app origin".to_owned(),
        ))
    }
}

/// Runs the final check on the UI queue, not before enqueueing the operation.
pub async fn dispatch<T: Send + 'static>(
    window: &WebviewWindow,
    session: &Session,
    operation: impl FnOnce(WebviewWindow, tauri::Url) -> Result<T, Failure> + Send + 'static,
) -> Result<T, Failure> {
    let (tx, rx) = oneshot::channel();
    let target = window.clone();
    let session = session.clone();
    window
        .run_on_main_thread(move || {
            if !tx.is_closed() {
                let result = session.run(|| {
                    if tx.is_closed() {
                        return Err(internal("the request was dropped"));
                    }
                    let origin = app_origin(&target)?;
                    operation(target, origin)
                });
                let _ = tx.send(result);
            }
        })
        .map_err(internal)?;
    rx.await
        .map_err(|_| internal("the UI queue did not answer"))?
}

async fn dom(
    app: &AppHandle,
    session: &Session,
    event: DomEvent,
    answer: oneshot::Receiver<Value>,
) -> DevResponse {
    let id = event.request_id.clone();
    let state = app.state::<DevCliState>();
    let pending = &state.pending;
    let sent = match main_window(app) {
        Ok(window) => {
            dispatch(&window, session, move |window, _| {
                window
                    .emit_to(window.label(), DOM_EVENT, event)
                    .map_err(|_| internal("could not dispatch a DOM request"))
            })
            .await
        }
        Err(error) => Err(error),
    };
    if let Err((code, message)) = sent {
        pending.remove(&id);
        return DevResponse::err(code, message);
    }
    match tokio::time::timeout(DOM_TIMEOUT, answer).await {
        Ok(Ok(answer)) => dom_response(answer),
        _ => {
            pending.remove(&id);
            DevResponse::err("timeout", "the window did not answer")
        }
    }
}

async fn handle(app: AppHandle, session: Session, request: DevRequest) -> DevResponse {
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
        } => match session.run(|| state.pending.register()) {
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
                dom(&app, &session, event, ticket.answer).await
            }
            Err((code, message)) => DevResponse::err(code, message),
        },
        DevRequest::Screenshot => done(
            match main_window(&app) {
                Ok(window) => dev_screenshot::capture(&window, &session).await,
                Err(e) => Err(e),
            }
            .map(DevPayload::Screenshot),
        ),
        DevRequest::Mobile { action } => done(
            state
                .mobile
                .run(&app, &session, action)
                .await
                .map(DevPayload::Mobile),
        ),
        DevRequest::Eval { code, timeout_ms } => {
            dev_eval::run(&app, &session, &code, timeout_ms).await
        }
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
    if let Some(item) = app.try_state::<TrayItem>() {
        let _ = item.0.set_checked(enabled);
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

    /// Listens without asking. Only for a confirmed request or the environment variable.
    async fn start(&self, app: &AppHandle, generation: u64) -> Result<(), String> {
        let _lifecycle = self.lifecycle.lock().await;
        if self.accepts_generation(generation) && !self.is_enabled() {
            let handle_app = app.clone();
            let session = Session::default();
            let gate = session.clone();
            let server = DevServer::bind(DISNANS_APP_ID, move |request| {
                Box::pin(handle(handle_app.clone(), gate.clone(), request))
            })
            .await
            .map_err(|e| e.to_string())?;
            let unneeded = {
                let mut current = lock(&self.server);
                if self.accepts_generation(generation) {
                    session.activate();
                    *current = Some((session, server));
                    None
                } else {
                    Some(server)
                }
            };
            if let Some(server) = unneeded {
                server.close().await;
            }
        }
        sync_ui(app);
        Ok(())
    }

    fn accepts_generation(&self, generation: u64) -> bool {
        self.generation.load(Ordering::SeqCst) == generation
            && self.exit_stage.load(Ordering::SeqCst) == 0
    }

    fn revoke(&self) -> Option<DevServer> {
        let mut current = lock(&self.server);
        self.generation.fetch_add(1, Ordering::SeqCst);
        let server = current.take().map(|(session, mut server)| {
            session.cancel();
            server.shutdown();
            server
        });
        self.pending.clear();
        server
    }

    /// Asks the user with a native dialog, and listens only when they agree.
    async fn enable_confirmed(&self, app: &AppHandle) -> Result<(), String> {
        let generation = self.generation.load(Ordering::SeqCst);
        if !self.accepts_generation(generation) || self.is_enabled() {
            return Ok(());
        }
        if self.confirming.swap(true, Ordering::SeqCst) {
            return Err("確認のダイアログを表示中です".to_owned());
        }
        let approved = confirm(app).await;
        self.confirming.store(false, Ordering::SeqCst);
        if approved {
            self.start(app, generation).await?;
        }
        Ok(())
    }

    async fn disable(&self, app: &AppHandle) {
        let server = self.revoke();
        let _lifecycle = self.lifecycle.lock().await;
        if let Some(server) = server {
            server.close().await;
        }
        self.mobile.restore(app).await;
        sync_ui(app);
    }

    /// Stops listening without waiting (the app exits).
    pub fn shutdown(&self) {
        drop(self.revoke());
    }
}

/// Called from `setup`: says that the app runs, and listens if the environment asks for it.
pub fn init(app: &AppHandle) {
    let marker_app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = marker_app.state::<DevCliState>();
        match running_lock_path(DISNANS_APP_ID)
            .map_err(|e| e.to_string())
            .and_then(|path| acquire_running_lock(&path).map_err(|e| e.to_string()))
        {
            Ok(file) => *lock(&state.running_lock) = Some(file),
            Err(e) => eprintln!("dev cli: cannot take the running lock: {e}"),
        }
    });
    if is_env_enabled() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = app.state::<DevCliState>().start(&app, 0).await {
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
        if state.is_enabled() || state.confirming.load(Ordering::SeqCst) {
            state.disable(&app).await;
        } else if let Err(e) = state.enable_confirmed(&app).await {
            eprintln!("dev cli: failed to start: {e}");
        }
        // A click toggles the check mark by itself; put the real state back
        sync_ui(&app);
    });
}

/// Requests a normal exit; `on_exit_requested` handles mobile restoration.
pub fn quit(app: &AppHandle, code: i32) {
    app.exit(code);
}

/// `RunEvent::ExitRequested`, which comes before the window state is saved.
pub fn on_exit_requested(app: &AppHandle, code: Option<i32>, api: &tauri::ExitRequestApi) {
    let state = app.state::<DevCliState>();
    if code == Some(tauri::RESTART_EXIT_CODE) {
        // A restart cannot be delayed or start a second restore.
        if state.exit_stage.swap(2, Ordering::SeqCst) == 0 {
            state.shutdown();
            state.mobile.restore_now(app);
        }
        return;
    }
    if state.exit_stage.load(Ordering::SeqCst) == 2 {
        return;
    }
    if state
        .exit_stage
        .compare_exchange(0, 1, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        api.prevent_exit();
        return;
    }
    let server = state.revoke();
    if !state.mobile.is_active() {
        state.exit_stage.store(2, Ordering::SeqCst);
        return;
    }
    api.prevent_exit();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<DevCliState>();
        let _ = tokio::time::timeout(Duration::from_secs(5), async {
            if let Some(server) = server {
                server.close().await;
            }
            state.mobile.restore(&app).await;
        })
        .await;
        state.exit_stage.store(2, Ordering::SeqCst);
        app.exit(code.unwrap_or(0));
    });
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

/// The last admission check from the renderer before it touches the app DOM or runs user code.
#[tauri::command]
pub fn dev_cli_claim_request(
    window: WebviewWindow,
    state: State<'_, DevCliState>,
    request_id: String,
    nonce: String,
) -> bool {
    app_origin(&window).is_ok()
        && lock(&state.server).is_some()
        && state.pending.claim(&request_id, &nonce)
}

/// The WebView's answer. It must carry the one-time ID and nonce of a claimed request.
#[tauri::command]
pub fn dev_cli_submit_result(
    state: State<'_, DevCliState>,
    request_id: String,
    nonce: String,
    payload: Value,
) -> Result<(), String> {
    if lock(&state.server).is_some() && state.pending.submit(&request_id, &nonce, payload) {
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
        assert!(!pending.submit(&ticket.id, &ticket.nonce, Value::Null));
        assert!(!pending.claim(&ticket.id, "wrong"));
        assert!(pending.claim(&ticket.id, &ticket.nonce));
        assert!(!pending.claim(&ticket.id, &ticket.nonce));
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
    fn rejects_old_dialog_approvals_and_cancelled_dispatches() {
        let state = DevCliState::default();
        let opened = state.generation.load(Ordering::SeqCst);
        let session = Session::default();
        session.activate();
        state.shutdown();
        session.cancel();
        assert!(!state.accepts_generation(opened));
        let newer = state.generation.load(Ordering::SeqCst);
        assert!(state.accepts_generation(newer));
        assert_eq!(
            session
                .run::<()>(|| panic!("cancelled operation ran"))
                .unwrap_err()
                .0,
            "disabled"
        );
        state.exit_stage.store(1, Ordering::SeqCst);
        assert!(!state.accepts_generation(newer));
    }

    #[test]
    fn only_the_exact_app_origin_is_allowed() {
        let url = |text| tauri::Url::parse(text).unwrap();
        let dev = url("http://localhost:5173/");
        assert!(same_origin(&url("http://localhost:5173/index.html"), &dev));
        for other in [
            "http://localhost:5174/",
            "https://localhost:5173/",
            "http://localhost.example:5173/",
            "about:blank",
        ] {
            assert!(!same_origin(&url(other), &dev));
        }
        assert!(same_origin(
            &url("tauri://localhost/index.html"),
            &url("tauri://localhost/")
        ));
        assert!(!same_origin(
            &url("http://tauri.localhost/"),
            &url("tauri://localhost/")
        ));
    }

    #[test]
    fn converts_the_dom_answer() {
        let answer = serde_json::json!({"ok": true, "result": {
            "total": 3, "returned": 1, "truncated": false, "truncated_bytes": false,
            "truncated_depth": false, "matches": [{"present": true, "value": "<p></p>"}]
        }});
        let mut answer = answer;
        answer["result"]["selector"] = serde_json::json!("dummy secret selector");
        let result = dom_response(answer);
        let json = serde_json::to_string(&result).unwrap();
        assert!(!json.contains("dummy secret"));
        assert!(!json.contains("selector"));
        let failed = dom_response(
            serde_json::json!({"ok": false, "code": "no_match", "message": "dummy secret"}),
        );
        assert_eq!(failed.code.as_deref(), Some("no_match"));
        assert!(!serde_json::to_string(&failed)
            .unwrap()
            .contains("dummy secret"));
    }
}
