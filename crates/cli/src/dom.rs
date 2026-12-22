//! `disnans dom`: reads the HTML of the running desktop app. It needs no server.

use std::io::{self, Write};
use std::time::Duration;

use disnans_client_core::dom_inspect::{
    DEFAULT_REQUEST_TIMEOUT, DISNANS_APP_ID, DomInspectError, DomRequest, DomSnapshot, Endpoint,
    default_endpoint, request_dom_at,
};

use crate::args::DomArgs;
use crate::output;

/// Longer than the app's own timeout, so that the app's answer arrives.
const TIMEOUT: Duration = DEFAULT_REQUEST_TIMEOUT.saturating_add(Duration::from_secs(2));

const HINT: &str = "ヒント: デスクトップ版の Disnans を起動し、「設定 → アプリ → CLI からの DOM 取得」をオンにしてください（DISNANS_DOM_INSPECT=1 を指定して起動しても有効になります）";

fn exit_code(error: &DomInspectError) -> u8 {
    match error {
        DomInspectError::InvalidAppId | DomInspectError::InvalidRequest(_) => 2,
        DomInspectError::NotAvailable(_) | DomInspectError::Timeout => 3,
        DomInspectError::Remote { code, .. } => match code.as_str() {
            "invalid_selector" | "invalid_request" => 2,
            "busy" | "timeout" => 3,
            _ => 1,
        },
        _ => 1,
    }
}

fn message(error: &DomInspectError) -> String {
    match error {
        DomInspectError::NotAvailable(detail) => {
            format!("起動中のアプリに接続できません ({detail})")
        }
        DomInspectError::Timeout => "アプリからの応答がありません".to_owned(),
        DomInspectError::Remote { code, message } => match code.as_str() {
            "invalid_selector" => format!("CSS セレクターが正しくありません: {message}"),
            "timeout" => "アプリの画面からの応答がありません".to_owned(),
            "busy" => "同時に処理できる数を超えています。少し待ってから実行してください".to_owned(),
            _ => error.to_string(),
        },
        _ => error.to_string(),
    }
}

fn report_error(error: &DomInspectError, stderr: &mut impl Write) -> u8 {
    let code = exit_code(error);
    let _ = writeln!(stderr, "エラー: {}", output::escape_human(&message(error)));
    if code == 3 {
        let _ = writeln!(stderr, "{HINT}");
    }
    code
}

fn write_snapshot(
    snapshot: &DomSnapshot,
    json: bool,
    stdout: &mut impl Write,
    stderr: &mut impl Write,
) -> io::Result<()> {
    if json {
        return writeln!(stdout, "{}", output::json_value(snapshot)?);
    }
    if snapshot.total_matches == 0 {
        return writeln!(stderr, "一致する要素はありません");
    }
    writeln!(stdout, "{}", output::escape_human_multiline(&snapshot.html))?;
    if snapshot.truncated {
        let reasons = snapshot
            .truncation_reasons
            .iter()
            .map(|reason| match reason.as_str() {
                "limit" => "要素数の上限 (--limit)".to_owned(),
                "max_depth" => "深さの上限 (--max-depth)".to_owned(),
                "max_bytes" => "サイズの上限 (--max-bytes)".to_owned(),
                other => output::escape_human(other),
            })
            .collect::<Vec<_>>()
            .join("、");
        writeln!(
            stderr,
            "注: 一部を省略しました: {reasons}（一致 {} 件中 {} 件）",
            snapshot.total_matches, snapshot.returned_matches
        )?;
    }
    Ok(())
}

pub async fn run(args: &DomArgs, stdout: &mut impl Write, stderr: &mut impl Write) -> u8 {
    match default_endpoint(DISNANS_APP_ID) {
        Ok(endpoint) => run_at(&endpoint, args, stdout, stderr).await,
        Err(e) => report_error(&e, stderr),
    }
}

async fn run_at(
    endpoint: &Endpoint,
    args: &DomArgs,
    stdout: &mut impl Write,
    stderr: &mut impl Write,
) -> u8 {
    let request = DomRequest {
        selector: args.selector.clone(),
        max_depth: args.max_depth,
        max_bytes: args.max_bytes,
        limit: args.limit,
        ..DomRequest::default()
    };
    match request_dom_at(endpoint, &request, TIMEOUT).await {
        Ok(snapshot) => match write_snapshot(&snapshot, args.json, stdout, stderr) {
            Ok(()) => 0,
            Err(e) if e.kind() == io::ErrorKind::BrokenPipe => 0,
            Err(e) => report_error(&DomInspectError::Io(e), stderr),
        },
        Err(e) => report_error(&e, stderr),
    }
}

#[cfg(test)]
mod tests {
    use disnans_client_core::dom_inspect::{DomInspectServer, DomResponse, HandlerFuture};

    use super::*;

    struct TestEndpoint {
        endpoint: Endpoint,
        #[cfg(unix)]
        _dir: tempfile::TempDir,
    }

    fn test_endpoint() -> TestEndpoint {
        #[cfg(unix)]
        {
            let dir = tempfile::tempdir().unwrap();
            TestEndpoint {
                endpoint: Endpoint::from_path(dir.path().join("app").join("d.sock")),
                _dir: dir,
            }
        }
        #[cfg(windows)]
        {
            TestEndpoint {
                endpoint: Endpoint::from_pipe_name(format!(
                    r"\\.\pipe\3pino-works-cli-test-{}",
                    disnans_client_core::dom_inspect::new_request_id()
                )),
            }
        }
    }

    fn handler(request: DomRequest) -> HandlerFuture {
        Box::pin(async move {
            let selector = request.selector.clone();
            let (total, html) = match selector.as_deref() {
                Some("[") => return DomResponse::err("invalid_selector", "bad"),
                Some("busy") => return DomResponse::err("busy", "busy"),
                Some("boom") => return DomResponse::err("capture_failed", "boom"),
                Some(".none") => (0, ""),
                _ => (3, "<p>\n\u{1b}[2J</p>"),
            };
            DomResponse::success(DomSnapshot {
                app: DISNANS_APP_ID.into(),
                window: request.window,
                title: "t".into(),
                selector,
                total_matches: total,
                returned_matches: total.min(1),
                truncated: total > 1,
                truncation_reasons: if total > 1 {
                    vec!["limit".into()]
                } else {
                    vec![]
                },
                html: html.into(),
            })
        })
    }

    fn args(selector: Option<&str>, json: bool) -> DomArgs {
        DomArgs {
            selector: selector.map(str::to_owned),
            max_depth: None,
            max_bytes: 1024,
            limit: 1,
            json,
        }
    }

    async fn run_case(endpoint: &Endpoint, args: DomArgs) -> (u8, String, String) {
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let code = run_at(endpoint, &args, &mut out, &mut err).await;
        (
            code,
            String::from_utf8(out).unwrap(),
            String::from_utf8(err).unwrap(),
        )
    }

    #[tokio::test]
    async fn writes_html_json_and_exit_codes() {
        let test = test_endpoint();
        let _server = DomInspectServer::bind_at(test.endpoint.clone(), handler)
            .await
            .unwrap();
        let endpoint = &test.endpoint;

        let (code, out, err) = run_case(endpoint, args(None, false)).await;
        assert_eq!(code, 0);
        assert_eq!(out, "<p>\n\\u{1B}[2J</p>\n");
        assert!(err.contains("--limit"), "{err}");

        let (code, out, err) = run_case(endpoint, args(None, true)).await;
        assert_eq!(code, 0);
        assert!(err.is_empty());
        let value: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(value["total_matches"], 3);
        assert_eq!(value["html"], "<p>\n\u{1b}[2J</p>");

        let (code, out, err) = run_case(endpoint, args(Some(".none"), false)).await;
        assert_eq!((code, out.as_str()), (0, ""));
        assert!(!err.is_empty());
        let (code, out, _) = run_case(endpoint, args(Some(".none"), true)).await;
        assert_eq!(code, 0);
        assert!(out.contains("\"total_matches\":0"), "{out}");

        for (selector, expected) in [("[", 2), ("busy", 3), ("boom", 1)] {
            let (code, out, err) = run_case(endpoint, args(Some(selector), false)).await;
            assert_eq!(code, expected, "{selector}: {err}");
            assert!(out.is_empty());
            assert_eq!(err.contains("DISNANS_DOM_INSPECT"), expected == 3);
        }
    }

    #[tokio::test]
    async fn a_missing_app_is_exit_code_3_with_a_hint() {
        let test = test_endpoint();
        let (code, out, err) = run_case(&test.endpoint, args(None, true)).await;
        assert_eq!(code, 3);
        assert!(out.is_empty());
        assert!(err.contains("DISNANS_DOM_INSPECT=1"), "{err}");
    }
}
