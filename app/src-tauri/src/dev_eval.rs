//! `disnans dev eval`: runs code with the WebView's own script execution (not the page's `eval`,
//! so the CSP stays as it is), awaits a Promise, and gets the result back through
//! `dev_cli_submit_result`.

use std::time::Duration;

use disnans_client_core::dev_ipc::{DevPayload, DevResponse, EvalResult};
use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::oneshot;

use crate::dev_cli::{internal, main_window, DevCliState, Failure};

/// What the wrapper returns at once when it parsed.
const SENTINEL: &str = "__DISNANS_DEV_EVAL_STARTED__";
/// Cap of the serialized value.
const MAX_OUTPUT_CHARS: usize = 512 * 1024;
/// The serializer, shared with its Vitest test.
const FORMATTER: &str = include_str!("../../src/lib/devEvalFormat.js");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Form {
    /// `async () => (code)`: the value of an expression.
    Expression,
    /// `async () => { code }`: statements with their own `return`.
    Block,
}

fn js_string(value: &str) -> String {
    Value::from(value).to_string()
}

fn build_eval_wrapper(code: &str, form: Form, request_id: &str, nonce: &str) -> String {
    let (open, code, close) = match form {
        Form::Expression => ("(", code.trim_end().trim_end_matches(';'), ")"),
        Form::Block => ("{", code, "}"),
    };
    let formatter = FORMATTER.replacen("export function", "function", 1);
    let (request_id, nonce) = (js_string(request_id), js_string(nonce));
    // The code is on its own lines, so that a trailing `//` comment does not eat the bracket
    format!(
        r#"(() => {{
const __ids = {{ requestId: {request_id}, nonce: {nonce} }};
const __max = {MAX_OUTPUT_CHARS};
const __format = (
{formatter}
);
const __internals = window.__TAURI_INTERNALS__;
const __invoke = __internals.invoke.bind(__internals);
const __text = (read) => {{ try {{ return String(read()); }} catch {{ return '[Unreadable]'; }} }};
(async () => {{
let __payload;
try {{
const __fn = async () => {open}
{code}
{close};
__payload = {{ ok: true, result: __format(await __fn(), __max) }};
}} catch (__err) {{
__payload = {{
ok: false,
message: __text(() => (__err instanceof Error ? `${{__err.name}}: ${{__err.message}}` : __err)),
stack: __err instanceof Error && typeof __err.stack === 'string' ? __err.stack : null,
}};
}}
await __invoke('dev_cli_submit_result', {{ ...__ids, payload: __payload }});
}})();
return '{SENTINEL}';
}})()"#
    )
}

/// What the wrapper submits.
#[derive(Deserialize)]
struct Answer {
    ok: bool,
    result: Option<EvalResult>,
    message: Option<String>,
    stack: Option<String>,
}

fn to_response(answer: Value) -> DevResponse {
    match serde_json::from_value::<Answer>(answer) {
        Ok(Answer {
            ok: true,
            result: Some(result),
            ..
        }) => DevResponse::success(DevPayload::Eval(result)),
        Ok(answer) => DevResponse::eval_error(answer.message.unwrap_or_default(), answer.stack),
        Err(_) => DevResponse::err("internal_error", "the window's answer is not valid"),
    }
}

/// Starts `script`. `Err` is a script that did not parse, so nothing of it ran.
type Started = oneshot::Sender<Result<(), String>>;

#[cfg(target_os = "linux")]
fn start(webview: tauri::webview::PlatformWebview, script: String, started: Started) {
    use webkit2gtk::WebViewExt;

    webview.inner().evaluate_javascript(
        &script,
        None,
        None,
        None::<&gdk::gio::Cancellable>,
        move |result| {
            let _ = started.send(result.map(|_| ()).map_err(|e| e.to_string()));
        },
    );
}

#[cfg(windows)]
fn start(webview: tauri::webview::PlatformWebview, script: String, started: Started) {
    use std::sync::{Arc, Mutex};
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_21;
    use webview2_com::{
        take_pwstr, ExecuteScriptCompletedHandler, ExecuteScriptWithResultCompletedHandler,
    };
    use windows::core::{Interface, HSTRING, PWSTR};

    use crate::dev_cli::lock;

    const SYNTAX: &str = "SyntaxError: the code could not be parsed";

    let started = Arc::new(Mutex::new(Some(started)));
    let report = |started: &Arc<Mutex<Option<Started>>>, result: Result<(), String>| {
        if let Some(tx) = lock(started).take() {
            let _ = tx.send(result);
        }
    };
    let expected = format!("\"{SENTINEL}\"");
    // SAFETY: COM calls on the UI thread (`with_webview`), with pointers to locals.
    let called = unsafe {
        webview.controller().CoreWebView2().and_then(|core| {
            let script = HSTRING::from(script);
            let done = started.clone();
            // The newer interface also tells the exception of a script that did not parse
            if let Ok(core) = core.cast::<ICoreWebView2_21>() {
                let handler = ExecuteScriptWithResultCompletedHandler::create(Box::new(
                    move |status, result| {
                        let outcome = status.and_then(|()| {
                            let Some(result) = result else {
                                return Ok(Err(SYNTAX.to_owned()));
                            };
                            let mut succeeded = windows::core::BOOL::default();
                            result.Succeeded(&mut succeeded)?;
                            if succeeded.as_bool() {
                                return Ok(Ok(()));
                            }
                            let exception = result.Exception()?;
                            let (mut name, mut message) = (PWSTR::null(), PWSTR::null());
                            exception.Name(&mut name)?;
                            exception.Message(&mut message)?;
                            let (name, message) = (take_pwstr(name), take_pwstr(message));
                            Ok(Err(format!("{name}: {message}")))
                        });
                        report(&done, outcome.unwrap_or_else(|e| Err(e.to_string())));
                        Ok(())
                    },
                ));
                core.ExecuteScriptWithResult(&script, &handler)
            } else {
                let handler =
                    ExecuteScriptCompletedHandler::create(Box::new(move |status, json| {
                        let outcome = match status {
                            Ok(()) if json == expected => Ok(()),
                            Ok(()) => Err(SYNTAX.to_owned()),
                            Err(e) => Err(e.to_string()),
                        };
                        report(&done, outcome);
                        Ok(())
                    }));
                core.ExecuteScript(&script, &handler)
            }
        })
    };
    if let Err(e) = called {
        report(&started, Err(e.to_string()));
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
fn start(_webview: tauri::webview::PlatformWebview, _script: String, started: Started) {
    let _ = started.send(Err("unsupported platform".to_owned()));
}

async fn execute(window: &WebviewWindow, script: String) -> Result<Result<(), String>, Failure> {
    let (tx, rx) = oneshot::channel();
    window
        .with_webview(move |webview| start(webview, script, tx))
        .map_err(internal)?;
    rx.await.map_err(|_| internal("the webview did not answer"))
}

async fn attempt(app: &AppHandle, code: &str, form: Form, id: &mut String) -> Option<DevResponse> {
    let state = app.state::<DevCliState>();
    let pending = &state.pending;
    let failed = |(code, message): Failure| Some(DevResponse::err(code, message));
    let ticket = match pending.register() {
        Ok(ticket) => ticket,
        Err(e) => return failed(e),
    };
    id.clone_from(&ticket.id);
    let script = build_eval_wrapper(code, form, &ticket.id, &ticket.nonce);
    let window = match main_window(app) {
        Ok(window) => window,
        Err(e) => return failed(e),
    };
    match execute(&window, script).await {
        Ok(Ok(())) => Some(match ticket.answer.await {
            Ok(answer) => to_response(answer),
            Err(_) => DevResponse::err("internal_error", "the request was dropped"),
        }),
        // Did not parse: try the other form, then report the parser's message
        Ok(Err(_)) if form == Form::Expression => None,
        Ok(Err(message)) => Some(DevResponse::eval_error(message, None)),
        Err(e) => failed(e),
    }
}

pub async fn run(app: &AppHandle, code: &str, timeout_ms: u64) -> DevResponse {
    let mut id = String::new();
    let response = tokio::time::timeout(Duration::from_millis(timeout_ms), async {
        match attempt(app, code, Form::Expression, &mut id).await {
            Some(response) => Some(response),
            None => {
                app.state::<DevCliState>().pending.remove(&id);
                attempt(app, code, Form::Block, &mut id).await
            }
        }
    })
    .await;
    app.state::<DevCliState>().pending.remove(&id);
    match response {
        Ok(Some(response)) => response,
        Ok(None) => DevResponse::err("internal_error", "no result"),
        Err(_) => DevResponse::err("timeout", "the code did not finish in time"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wraps_an_expression_or_statements_on_their_own_lines() {
        let expression = build_eval_wrapper("document.title; ", Form::Expression, "id", "n");
        assert!(expression.contains("const __fn = async () => (\ndocument.title\n);\n"));
        let comment = build_eval_wrapper("1 + 2 // sum", Form::Expression, "id", "n");
        assert!(comment.contains("(\n1 + 2 // sum\n);\n"));
        let block = build_eval_wrapper("const x = 1; return x;", Form::Block, "id", "n");
        assert!(block.contains("async () => {\nconst x = 1; return x;\n};\n"));
    }

    #[test]
    fn includes_the_shared_serializer_and_the_sentinel() {
        let script = build_eval_wrapper("1", Form::Expression, "id", "n");
        assert!(script.contains("function formatEvalValue(value, maxChars)"));
        assert!(!script.contains("export function"));
        assert!(script.contains(&format!("return '{SENTINEL}';")));
        assert!(!script.contains("new Function"));
    }

    #[test]
    fn the_id_and_nonce_cannot_break_out_of_their_strings() {
        let script = build_eval_wrapper("1", Form::Expression, "a\"};x()//", "b\n");
        assert!(script.contains(r#"requestId: "a\"};x()//", nonce: "b\n" };"#));
    }

    #[test]
    fn converts_answers() {
        let ok = to_response(serde_json::json!({"ok": true, "result": {
            "type": "number", "json_serializable": true, "value": 3,
            "display": "3", "truncated": false
        }}));
        let DevPayload::Eval(result) = ok.into_result().unwrap() else {
            panic!("not eval");
        };
        assert_eq!(result.value, 3);
        let thrown =
            to_response(serde_json::json!({"ok": false, "message": "Error: x", "stack": "at y"}));
        assert_eq!(thrown.code.as_deref(), Some("eval_error"));
        assert_eq!(thrown.stack.as_deref(), Some("at y"));
    }
}
