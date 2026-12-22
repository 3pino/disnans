//! Read-only DOM inspection from the CLI (`disnans dom`). The local IPC server is
//! `disnans_client_core::dom_inspect`; the WebView serializes its own DOM (src/lib/domInspect.ts)
//! and answers with `dom_inspect_reply`. It is off unless the user turns it on in the settings or
//! starts the app with `DISNANS_DOM_INSPECT=1`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use disnans_client_core::dom_inspect::{
    new_request_id, DomInspectServer, DomRequest, DomResponse, DomSnapshot,
    DEFAULT_REQUEST_TIMEOUT, DISNANS_APP_ID,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::oneshot;

pub const ENV_VAR: &str = "DISNANS_DOM_INSPECT";
/// Same value as in src/lib/domInspect.ts.
pub const DOM_INSPECT_EVENT: &str = "dom-inspect-request";

fn env_value_enables(value: &str) -> bool {
    let value = value.trim();
    value == "1" || value.eq_ignore_ascii_case("true")
}

pub fn is_env_enabled() -> bool {
    std::env::var(ENV_VAR).is_ok_and(|v| env_value_enables(&v))
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DomInspectStatus {
    pub enabled: bool,
    pub env_enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDomEvent {
    pub id: String,
    pub selector: Option<String>,
    pub max_depth: Option<usize>,
    pub max_bytes: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDomReply {
    pub ok: bool,
    pub title: Option<String>,
    pub total_matches: Option<usize>,
    pub returned_matches: Option<usize>,
    pub truncated: Option<bool>,
    pub truncation_reasons: Option<Vec<String>>,
    pub html: Option<String>,
    pub code: Option<String>,
    pub message: Option<String>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Requests waiting for the WebView's answer.
#[derive(Clone, Default)]
struct Pending(Arc<Mutex<HashMap<String, oneshot::Sender<WebDomReply>>>>);

impl Pending {
    fn register(&self) -> (String, oneshot::Receiver<WebDomReply>) {
        let id = new_request_id();
        let (tx, rx) = oneshot::channel();
        lock(&self.0).insert(id.clone(), tx);
        (id, rx)
    }

    fn remove(&self, id: &str) {
        lock(&self.0).remove(id);
    }

    /// False for an unknown (or already answered) ID.
    fn complete(&self, id: &str, reply: WebDomReply) -> bool {
        let sender = lock(&self.0).remove(id);
        sender.is_some_and(|tx| tx.send(reply).is_ok())
    }

    fn clear(&self) {
        lock(&self.0).clear();
    }
}

#[derive(Default)]
pub struct DomInspectState {
    server: Mutex<Option<DomInspectServer>>,
    pending: Pending,
    /// Keeps enabling and disabling from overlapping.
    lifecycle: tokio::sync::Mutex<()>,
}

fn to_response(window: String, selector: Option<String>, reply: WebDomReply) -> DomResponse {
    if !reply.ok {
        return DomResponse::err(
            reply.code.unwrap_or_else(|| "capture_failed".to_owned()),
            reply.message.unwrap_or_default(),
        );
    }
    let Some(html) = reply.html else {
        return DomResponse::err("capture_failed", "the reply has no HTML");
    };
    DomResponse::success(DomSnapshot {
        app: DISNANS_APP_ID.to_owned(),
        window,
        title: reply.title.unwrap_or_default(),
        selector,
        total_matches: reply.total_matches.unwrap_or_default(),
        returned_matches: reply.returned_matches.unwrap_or_default(),
        truncated: reply.truncated.unwrap_or_default(),
        truncation_reasons: reply.truncation_reasons.unwrap_or_default(),
        html,
    })
}

async fn handle(app: AppHandle, pending: Pending, request: DomRequest) -> DomResponse {
    let Some(window) = app.get_webview_window(&request.window) else {
        return DomResponse::err("window_not_found", "no such window");
    };
    let (id, rx) = pending.register();
    let event = WebDomEvent {
        id: id.clone(),
        selector: request.selector.clone(),
        max_depth: request.max_depth,
        max_bytes: request.max_bytes,
        limit: request.limit,
    };
    if let Err(e) = window.emit_to(window.label(), DOM_INSPECT_EVENT, event) {
        pending.remove(&id);
        return DomResponse::err("emit_failed", e.to_string());
    }
    match tokio::time::timeout(DEFAULT_REQUEST_TIMEOUT, rx).await {
        Ok(Ok(reply)) => to_response(request.window, request.selector, reply),
        _ => {
            pending.remove(&id);
            DomResponse::err("timeout", "the window did not answer")
        }
    }
}

impl DomInspectState {
    pub fn status(&self) -> DomInspectStatus {
        DomInspectStatus {
            enabled: lock(&self.server).is_some(),
            env_enabled: is_env_enabled(),
        }
    }

    pub async fn start(&self, app: AppHandle) -> Result<DomInspectStatus, String> {
        let _lifecycle = self.lifecycle.lock().await;
        if lock(&self.server).is_none() {
            let pending = self.pending.clone();
            let server = DomInspectServer::bind(DISNANS_APP_ID, move |request| {
                Box::pin(handle(app.clone(), pending.clone(), request))
            })
            .await
            .map_err(|e| e.to_string())?;
            *lock(&self.server) = Some(server);
        }
        Ok(self.status())
    }

    /// Stops listening without waiting (used when the app exits).
    pub fn stop(&self) -> DomInspectStatus {
        let server = lock(&self.server).take();
        if let Some(mut server) = server {
            server.shutdown();
        }
        self.pending.clear();
        self.status()
    }

    /// Stops listening and waits until the endpoint is free to be used again.
    pub async fn disable(&self) -> DomInspectStatus {
        let _lifecycle = self.lifecycle.lock().await;
        let server = lock(&self.server).take();
        if let Some(server) = server {
            server.close().await;
        }
        self.pending.clear();
        self.status()
    }

    pub fn complete(&self, id: &str, reply: WebDomReply) {
        self.pending.complete(id, reply);
    }

    pub fn shutdown(&self) {
        self.stop();
    }
}

#[tauri::command]
pub fn dom_inspect_status(state: State<'_, DomInspectState>) -> DomInspectStatus {
    state.status()
}

#[tauri::command]
pub async fn dom_inspect_set_enabled(
    app: AppHandle,
    state: State<'_, DomInspectState>,
    enabled: bool,
) -> Result<DomInspectStatus, String> {
    if enabled {
        state.start(app).await
    } else {
        Ok(state.disable().await)
    }
}

#[tauri::command]
pub fn dom_inspect_reply(state: State<'_, DomInspectState>, id: String, reply: WebDomReply) {
    state.complete(&id, reply);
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
    fn a_reply_completes_only_its_own_pending_request() {
        let state = DomInspectState::default();
        let (id, mut rx) = state.pending.register();
        assert!(!state.pending.complete("unknown", WebDomReply::default()));
        assert!(rx.try_recv().is_err());
        state.complete(
            &id,
            WebDomReply {
                ok: true,
                ..WebDomReply::default()
            },
        );
        assert!(rx.try_recv().unwrap().ok);
        assert!(!state.pending.complete(&id, WebDomReply::default()));
    }

    #[test]
    fn stop_drops_pending_requests() {
        let state = DomInspectState::default();
        let (id, mut rx) = state.pending.register();
        assert!(!state.stop().enabled);
        assert!(matches!(
            rx.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        ));
        assert!(!state.pending.complete(&id, WebDomReply::default()));
    }

    #[test]
    fn converts_the_web_reply() {
        let reply: WebDomReply = serde_json::from_value(serde_json::json!({
            "ok": true, "title": "t", "totalMatches": 3, "returnedMatches": 1,
            "truncated": true, "truncationReasons": ["limit"], "html": "<p></p>"
        }))
        .unwrap();
        let snapshot = to_response("main".into(), Some("p".into()), reply)
            .into_result()
            .unwrap();
        assert_eq!(snapshot.total_matches, 3);
        assert_eq!(snapshot.truncation_reasons, ["limit"]);
        let failed = to_response("main".into(), None, WebDomReply::default());
        assert_eq!(failed.code.as_deref(), Some("capture_failed"));
    }
}
