//! `disnans dev`: talks to the running desktop app. It needs no server.

use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use disnans_client_core::dev_ipc::{
    DISNANS_APP_ID, DOM_TIMEOUT, DevError, DevPayload, DevRequest, DomMode, DomResult, Endpoint,
    EvalResult, MAX_EVAL_CODE_BYTES, MobileAction, MobileResult, ScreenshotResult, WINDOW_TIMEOUT,
    default_endpoint, request_at, running_lock_path,
};
use serde::Serialize;

use crate::args::{DevAction, EvalArgs, MobileArgs, ScreenshotArgs, Switch};
use crate::output;

/// Added to the app's own timeouts, so that the app's answer arrives.
const MARGIN: Duration = Duration::from_secs(3);
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

#[derive(Debug)]
enum Error {
    Dev(DevError),
    Usage(String),
    Io(io::Error),
}

impl From<DevError> for Error {
    fn from(value: DevError) -> Self {
        Self::Dev(value)
    }
}
impl From<io::Error> for Error {
    fn from(value: io::Error) -> Self {
        Self::Io(value)
    }
}

impl Error {
    fn exit_code(&self) -> u8 {
        match self {
            Self::Usage(_) => 2,
            Self::Io(_) => 1,
            Self::Dev(e) => match e.code() {
                "invalid_selector" | "invalid_request" => 2,
                "app_not_running" | "disabled" | "timeout" | "busy" => 3,
                _ => 1,
            },
        }
    }

    fn message(&self) -> String {
        let error = match self {
            Self::Usage(message) => return message.clone(),
            Self::Io(e) => return format!("入出力に失敗しました: {e}"),
            Self::Dev(e) => e,
        };
        let detail = match error {
            DevError::Remote { message, .. } => message.clone(),
            other => other.to_string(),
        };
        match error.code() {
            "app_not_running" => {
                "Disnans が起動していません。デスクトップ版 Disnans を起動してください。".to_owned()
            }
            "disabled" => "Disnans は起動していますが、開発者 CLI がオフです。「設定 → アプリ → 開発者 CLI」またはトレイメニューからオンにしてください。".to_owned(),
            "invalid_selector" => "CSS セレクターが不正です".to_owned(),
            "no_match" => "セレクターに一致する要素がありません".to_owned(),
            "wrong_origin" => "Disnans のウィンドウがアプリの画面を表示していません".to_owned(),
            "window_hidden" => "ウィンドウが非表示（トレイに格納中）です。ウィンドウを表示してから実行してください。".to_owned(),
            "window_minimized" => "ウィンドウが最小化されています。ウィンドウを元に戻してから実行してください。".to_owned(),
            "capture_failed" => format!("スクリーンショットを撮れませんでした: {detail}"),
            "eval_error" if detail.is_empty() => "JavaScript の実行に失敗しました".to_owned(),
            "eval_error" => format!("JavaScript の実行に失敗しました: {detail}"),
            "timeout" => "時間内に応答がありませんでした".to_owned(),
            "busy" => "同時に処理できる数を超えています。少し待ってから実行してください".to_owned(),
            "invalid_request" => format!("指定が不正です: {detail}"),
            _ if matches!(error, DevError::Remote { .. }) => "アプリ内でエラーが発生しました".to_owned(),
            _ => format!("開発者 CLI の処理に失敗しました: {detail}"),
        }
    }
}

/// `json` is `dev eval --json`: its exception is one JSON line, still on stderr.
fn report_error(error: &Error, json: bool, stderr: &mut impl Write) -> u8 {
    let thrown = match error {
        Error::Dev(DevError::Remote {
            code,
            message,
            stack,
            truncated,
        }) if code == "eval_error" => Some((code, message, stack, *truncated)),
        _ => None,
    };
    if let Some((code, message, stack, truncated)) = thrown
        && json
    {
        let value = serde_json::json!({
            "code": code, "message": message, "stack": stack, "truncated": truncated,
        });
        if let Ok(line) = output::json_value(&value) {
            let _ = writeln!(stderr, "{line}");
        }
        return error.exit_code();
    }
    let _ = writeln!(
        stderr,
        "エラー: {}",
        output::escape_human_multiline(&error.message())
    );
    if let Some((_, _, stack, truncated)) = thrown {
        if let Some(stack) = stack.as_deref().filter(|stack| !stack.is_empty()) {
            let _ = writeln!(stderr, "{}", output::escape_human_multiline(stack));
        }
        if truncated {
            let _ = writeln!(stderr, "注: 例外の内容が長いため、一部を省略しました");
        }
    }
    error.exit_code()
}

/// Where the app listens, and where the CLI puts files.
struct Context<'a> {
    endpoint: &'a Endpoint,
    lock: &'a Path,
    cwd: &'a Path,
}

fn eval_code(args: &EvalArgs, stdin: &mut impl Read) -> Result<String, Error> {
    if args.code != "-" {
        return Ok(args.code.clone());
    }
    let mut bytes = Vec::new();
    stdin
        .take(MAX_EVAL_CODE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_EVAL_CODE_BYTES {
        return Err(Error::Usage("コードは 1 MiB までです".to_owned()));
    }
    let code = String::from_utf8(bytes)
        .map_err(|_| Error::Usage("コードは UTF-8 で入力してください".to_owned()))?;
    if code.trim().is_empty() {
        return Err(Error::Usage("コードが空です".to_owned()));
    }
    Ok(code)
}

async fn send(
    context: &Context<'_>,
    request: &DevRequest,
    timeout: Duration,
) -> Result<DevPayload, Error> {
    Ok(request_at(context.endpoint, context.lock, request, timeout + MARGIN).await?)
}

fn unexpected() -> Error {
    Error::Dev(DevError::Protocol("unexpected response".to_owned()))
}

fn write_json(value: &impl Serialize, stdout: &mut impl Write) -> Result<(), Error> {
    let json = output::json_value(value).map_err(io::Error::from)?;
    writeln!(stdout, "{json}")?;
    Ok(())
}

fn write_dom(
    json: bool,
    mode: &DomMode,
    all: bool,
    limit: usize,
    result: &DomResult,
    stdout: &mut impl Write,
    stderr: &mut impl Write,
) -> Result<(), Error> {
    if json {
        return write_json(result, stdout);
    }
    if *mode == DomMode::Count {
        writeln!(stdout, "{}", result.total)?;
        return Ok(());
    }
    let attr = match mode {
        DomMode::Attr { name } => Some(output::escape_human(name)),
        _ => None,
    };
    for (index, found) in result.matches.iter().enumerate() {
        match (&found.value, found.present) {
            (Some(value), true) => {
                writeln!(stdout, "{}", output::escape_human_multiline(value))?;
            }
            _ => {
                let name = attr.as_deref().unwrap_or_default();
                if all {
                    // An empty line keeps one line per match
                    writeln!(stdout)?;
                    writeln!(
                        stderr,
                        "属性 \"{name}\" は指定されていません（{} 件目）",
                        index + 1
                    )?;
                } else {
                    writeln!(stderr, "属性 \"{name}\" は指定されていません")?;
                }
            }
        }
    }
    if result.truncated {
        let mut flags = Vec::new();
        if result.truncated_bytes {
            flags.push("サイズの上限（--max-bytes で変更）");
        }
        if result.truncated_depth {
            flags.push("深さの上限（--max-depth で変更）");
        }
        if all && result.total > limit {
            flags.push("要素数の上限（--limit で変更）");
        }
        writeln!(
            stderr,
            "注: 出力を一部省略しました: {}。一致 {} 件中 {} 件を出力しました",
            flags.join("、"),
            result.total,
            result.returned
        )?;
    }
    Ok(())
}

/// Creates the file without ever leaving an empty or half-written one.
fn save_png(path: Option<&Path>, cwd: &Path, bytes: &[u8]) -> io::Result<PathBuf> {
    let write_new = |path: &Path| -> io::Result<()> {
        let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
        if let Err(e) = file.write_all(bytes) {
            drop(file);
            let _ = fs::remove_file(path);
            return Err(e);
        }
        Ok(())
    };
    if let Some(path) = path {
        // `join` keeps an absolute path as it is
        let path = cwd.join(path);
        let mut part = path.clone().into_os_string();
        part.push(format!(".{}.part", std::process::id()));
        let part = PathBuf::from(part);
        write_new(&part)?;
        if let Err(e) = fs::rename(&part, &path) {
            let _ = fs::remove_file(&part);
            return Err(e);
        }
        return Ok(path);
    }
    let stamp = jiff::Zoned::now().strftime("%Y%m%d-%H%M%S").to_string();
    for n in 0..1000 {
        let suffix = if n == 0 {
            String::new()
        } else {
            format!("-{n}")
        };
        let path = cwd.join(format!("disnans-{stamp}{suffix}.png"));
        match write_new(&path) {
            Ok(()) => return Ok(path),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

fn write_screenshot(
    args: &ScreenshotArgs,
    result: &ScreenshotResult,
    cwd: &Path,
    stdout: &mut impl Write,
) -> Result<(), Error> {
    let png = base64::engine::general_purpose::STANDARD
        .decode(&result.png_base64)
        .ok()
        .filter(|png| png.len() > PNG_SIGNATURE.len() && png.starts_with(PNG_SIGNATURE))
        .ok_or_else(|| {
            Error::Dev(DevError::Remote {
                code: "capture_failed".to_owned(),
                message: "画像が空か壊れています".to_owned(),
                stack: None,
                truncated: false,
            })
        })?;
    let path = save_png(args.path.as_deref(), cwd, &png)?;
    let path = path.display().to_string();
    if args.json {
        let saved = serde_json::json!({
            "path": path, "width": result.width, "height": result.height, "bytes": png.len(),
        });
        write_json(&saved, stdout)
    } else {
        // Keeps the backslashes of Windows paths
        writeln!(stdout, "{}", output::escape_human_multiline(&path))?;
        Ok(())
    }
}

fn write_mobile(
    args: &MobileArgs,
    result: &MobileResult,
    stdout: &mut impl Write,
) -> Result<(), Error> {
    if args.json {
        return write_json(result, stdout);
    }
    let state = if result.enabled { "on" } else { "off" };
    writeln!(stdout, "{state} ({}x{})", result.width, result.height)?;
    Ok(())
}

fn write_eval(
    args: &EvalArgs,
    result: &EvalResult,
    stdout: &mut impl Write,
    stderr: &mut impl Write,
) -> Result<(), Error> {
    if args.json {
        return write_json(result, stdout);
    }
    let text = match &result.value {
        serde_json::Value::String(text) if result.json_serializable => text.clone(),
        value if result.json_serializable => {
            serde_json::to_string_pretty(value).map_err(io::Error::from)?
        }
        _ => result.display.clone(),
    };
    writeln!(stdout, "{}", output::escape_human_multiline(&text))?;
    if result.truncated {
        writeln!(stderr, "注: 結果が大きいため、一部を省略しました")?;
    }
    Ok(())
}

async fn execute(
    action: &DevAction,
    context: &Context<'_>,
    stdin: &mut impl Read,
    stdout: &mut impl Write,
    stderr: &mut impl Write,
) -> Result<(), Error> {
    match action {
        DevAction::Screenshot(args) => {
            match send(context, &DevRequest::Screenshot, WINDOW_TIMEOUT).await? {
                DevPayload::Screenshot(result) => {
                    write_screenshot(args, &result, context.cwd, stdout)
                }
                _ => Err(unexpected()),
            }
        }
        DevAction::Mobile(args) => {
            let action = match args.action {
                None => MobileAction::Status,
                Some(Switch::On) => MobileAction::On,
                Some(Switch::Off) => MobileAction::Off,
            };
            match send(context, &DevRequest::Mobile { action }, WINDOW_TIMEOUT).await? {
                DevPayload::Mobile(result) => write_mobile(args, &result, stdout),
                _ => Err(unexpected()),
            }
        }
        DevAction::Dom(args) => {
            let request = args.request().map_err(Error::Usage)?;
            let DevRequest::Dom {
                mode, all, limit, ..
            } = &request
            else {
                return Err(unexpected());
            };
            match send(context, &request, DOM_TIMEOUT).await? {
                DevPayload::Dom(result) => {
                    write_dom(args.json, mode, *all, *limit, &result, stdout, stderr)
                }
                _ => Err(unexpected()),
            }
        }
        DevAction::Eval(args) => {
            let request = DevRequest::Eval {
                code: eval_code(args, stdin)?,
                timeout_ms: args.timeout_ms,
            };
            let timeout = Duration::from_millis(args.timeout_ms);
            match send(context, &request, timeout).await? {
                DevPayload::Eval(result) => write_eval(args, &result, stdout, stderr),
                _ => Err(unexpected()),
            }
        }
    }
}

async fn run_at(
    action: &DevAction,
    context: &Context<'_>,
    stdin: &mut impl Read,
    stdout: &mut impl Write,
    stderr: &mut impl Write,
) -> u8 {
    match execute(action, context, stdin, stdout, stderr).await {
        Ok(()) => 0,
        Err(Error::Io(e)) if e.kind() == io::ErrorKind::BrokenPipe => 0,
        Err(e) => {
            let json = matches!(action, DevAction::Eval(args) if args.json);
            report_error(&e, json, stderr)
        }
    }
}

pub async fn run(
    action: &DevAction,
    stdin: &mut impl Read,
    stdout: &mut impl Write,
    stderr: &mut impl Write,
) -> u8 {
    let paths = default_endpoint(DISNANS_APP_ID).and_then(|endpoint| {
        let lock = running_lock_path(DISNANS_APP_ID)?;
        Ok((endpoint, lock))
    });
    let (endpoint, lock) = match paths {
        Ok(paths) => paths,
        Err(e) => return report_error(&Error::Dev(e), false, stderr),
    };
    let cwd = match std::env::current_dir() {
        Ok(cwd) => cwd,
        Err(e) => return report_error(&Error::Io(e), false, stderr),
    };
    let context = Context {
        endpoint: &endpoint,
        lock: &lock,
        cwd: &cwd,
    };
    run_at(action, &context, stdin, stdout, stderr).await
}

#[cfg(test)]
mod tests {
    use clap::Parser;
    use disnans_client_core::dev_ipc::{
        DevResponse, DevServer, DomMatch, HandlerFuture, acquire_running_lock,
    };

    use super::*;
    use crate::args::{Cli, Command};

    struct Test {
        endpoint: Endpoint,
        lock: PathBuf,
        cwd: tempfile::TempDir,
    }

    fn setup() -> Test {
        let cwd = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        let endpoint = Endpoint::from_path(cwd.path().join("app").join("d.sock"));
        #[cfg(windows)]
        let endpoint = Endpoint::from_pipe_name(format!(
            r"\\.\pipe\3pino-works-cli-test-{}",
            disnans_client_core::dev_ipc::new_secret().unwrap()
        ));
        Test {
            endpoint,
            lock: cwd.path().join("app").join("running.lock"),
            cwd,
        }
    }

    fn png() -> String {
        let mut bytes = PNG_SIGNATURE.to_vec();
        bytes.extend_from_slice(b"data");
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    fn dom(request: &DevRequest) -> DevResponse {
        let DevRequest::Dom {
            selector,
            mode,
            all,
            max_depth,
            max_bytes,
            limit,
        } = request
        else {
            return DevResponse::err("internal_error", "not dom");
        };
        match selector.as_str() {
            selector if selector.starts_with('[') => {
                return DevResponse::err("invalid_selector", selector);
            }
            selector if selector.starts_with(".none") && *mode != DomMode::Count => {
                return DevResponse::err("no_match", selector);
            }
            _ => {}
        }
        let total = if selector == ".none" { 0 } else { 3 };
        let value = format!("{mode:?} {all} {max_depth:?} {max_bytes} {limit}\n\u{1b}");
        let matches = if *mode == DomMode::Count {
            vec![]
        } else {
            vec![DomMatch {
                present: selector != ".bare",
                value: (selector != ".bare").then_some(value),
            }]
        };
        let truncated = selector == ".cut";
        DevResponse::success(DevPayload::Dom(DomResult {
            total,
            returned: matches.len(),
            truncated,
            truncated_bytes: truncated,
            truncated_depth: truncated,
            matches,
        }))
    }

    fn handler(request: DevRequest) -> HandlerFuture {
        Box::pin(async move {
            match &request {
                DevRequest::Dom { .. } => dom(&request),
                DevRequest::Screenshot => {
                    DevResponse::success(DevPayload::Screenshot(ScreenshotResult {
                        png_base64: png(),
                        width: 390,
                        height: 844,
                        bytes: 12,
                    }))
                }
                DevRequest::Mobile { action } => {
                    let enabled = *action == MobileAction::On;
                    DevResponse::success(DevPayload::Mobile(MobileResult {
                        enabled,
                        width: if enabled { 390 } else { 1200 },
                        height: if enabled { 844 } else { 800 },
                        is_mobile: enabled,
                    }))
                }
                DevRequest::Eval { code, timeout_ms } => match code.as_str() {
                    "boom" => DevResponse::eval_error("Error: boom", Some("at boom:1".into())),
                    "long" => DevResponse {
                        error_truncated: true,
                        ..DevResponse::eval_error("Error: cut", None)
                    },
                    "hidden" => DevResponse::err("window_hidden", "m"),
                    "undefined" => DevResponse::success(DevPayload::Eval(EvalResult {
                        value_type: "undefined".into(),
                        json_serializable: false,
                        value: serde_json::Value::Null,
                        display: "undefined".into(),
                        truncated: true,
                    })),
                    _ => DevResponse::success(DevPayload::Eval(EvalResult {
                        value_type: "string".into(),
                        json_serializable: true,
                        value: serde_json::json!(format!("{code}|{timeout_ms}")),
                        display: code.clone(),
                        truncated: false,
                    })),
                },
            }
        })
    }

    impl Test {
        async fn run(&self, args: &[&str], input: &str) -> (u8, String, String) {
            let args = ["disnans", "dev"].iter().chain(args);
            let Command::Dev(action) = Cli::try_parse_from(args).unwrap().command else {
                panic!("not dev");
            };
            let context = Context {
                endpoint: &self.endpoint,
                lock: &self.lock,
                cwd: self.cwd.path(),
            };
            let (mut out, mut err) = (Vec::new(), Vec::new());
            let code = run_at(&action, &context, &mut input.as_bytes(), &mut out, &mut err).await;
            (
                code,
                String::from_utf8(out).unwrap(),
                String::from_utf8(err).unwrap(),
            )
        }

        async fn serve(&self) -> DevServer {
            DevServer::bind_at(self.endpoint.clone(), handler)
                .await
                .unwrap()
        }
    }

    fn json(text: &str) -> serde_json::Value {
        serde_json::from_str(text).unwrap()
    }

    #[tokio::test]
    async fn dom_modes_options_and_notices() {
        let test = setup();
        let _server = test.serve().await;

        let (code, out, err) = test.run(&["dom", "selector=a[href=\"x=y\"] b"], "").await;
        assert_eq!((code, err.as_str()), (0, ""));
        assert_eq!(out, "Outer false None 131072 20\n\\u{1B}\n");

        for (flags, mode) in [
            ("inner", "Inner"),
            ("text", "Text"),
            ("attr=-x", "Attr { name: \"-x\" }"),
            ("css=--accent", "Css { prop: \"--accent\" }"),
        ] {
            let args = ["dom", "selector=p", flags];
            let (code, out, err) = test.run(&args, "").await;
            assert_eq!(code, 0, "{err}");
            assert!(out.starts_with(mode), "{out}");
        }

        let args = [
            "dom",
            "selector=p",
            "all",
            "--max-depth",
            "2",
            "--max-bytes",
            "9",
            "--limit",
            "1",
        ];
        let (_, out, _) = test.run(&args, "").await;
        assert!(out.starts_with("Outer true Some(2) 9 1"), "{out}");

        let (code, out, _) = test.run(&["dom", "selector=.none", "total"], "").await;
        assert_eq!((code, out.as_str()), (0, "0\n"));
        let (code, out, _) = test
            .run(&["dom", "selector=p", "total", "--json"], "")
            .await;
        assert_eq!(code, 0);
        assert_eq!(json(&out)["total"], 3);
        assert!(json(&out).get("selector").is_none());

        let (code, out, err) = test.run(&["dom", "selector=.bare", "attr=title"], "").await;
        assert_eq!((code, out.as_str()), (0, ""));
        assert!(err.contains("属性 \"title\" は指定されていません"), "{err}");

        let (code, out, err) = test
            .run(&["dom", "selector=.cut", "all", "--limit", "1"], "")
            .await;
        assert_eq!(code, 0);
        assert!(!out.is_empty());
        for flag in ["--max-bytes", "--max-depth", "--limit"] {
            assert!(err.contains(flag), "{err}");
        }

        for (selector, exit, text) in [
            (".none[data-secret=dummy-secret]", 1, "一致する要素"),
            ("[dummy-secret", 2, "不正"),
        ] {
            let (code, out, err) = test
                .run(&["dom", &format!("selector={selector}")], "")
                .await;
            assert_eq!(code, exit, "{err}");
            assert!(out.is_empty());
            assert!(err.contains(text), "{err}");
            assert!(!err.contains("dummy-secret"), "{err}");
        }
    }

    #[tokio::test]
    async fn screenshot_writes_a_png() {
        let test = setup();
        let _server = test.serve().await;

        let (code, out, err) = test.run(&["screenshot", "path=a = b.png"], "").await;
        assert_eq!(code, 0, "{err}");
        assert!(out.trim_end().ends_with("a = b.png"), "{out}");
        let bytes = fs::read(test.cwd.path().join("a = b.png")).unwrap();
        assert!(bytes.starts_with(PNG_SIGNATURE));

        // Without a path: two new files with a time stamp
        let mut paths = Vec::new();
        for _ in 0..2 {
            let (code, out, err) = test.run(&["screenshot", "--json"], "").await;
            assert_eq!(code, 0, "{err}");
            let value = json(&out);
            assert_eq!(value["width"], 390);
            assert_eq!(value["bytes"], 12);
            paths.push(PathBuf::from(value["path"].as_str().unwrap()));
        }
        assert_ne!(paths[0], paths[1]);
        for path in paths {
            assert_eq!(path.parent(), Some(test.cwd.path()));
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            assert!(name.starts_with("disnans-") && name.ends_with(".png"));
            assert!(path.exists());
        }
    }

    #[test]
    fn an_empty_or_corrupt_image_is_never_written() {
        let dir = tempfile::tempdir().unwrap();
        let args = ScreenshotArgs {
            path: Some("x.png".into()),
            json: false,
        };
        for png_base64 in ["", "bm90IGEgcG5n", "!!"] {
            let result = ScreenshotResult {
                png_base64: png_base64.into(),
                width: 1,
                height: 1,
                bytes: 0,
            };
            let error = write_screenshot(&args, &result, dir.path(), &mut Vec::new()).unwrap_err();
            assert_eq!(error.exit_code(), 1);
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn mobile_and_eval() {
        let test = setup();
        let _server = test.serve().await;

        for (args, expected) in [
            (&["mobile"][..], "off (1200x800)\n"),
            (&["mobile", "on"], "on (390x844)\n"),
            (&["mobile", "off"], "off (1200x800)\n"),
        ] {
            let (code, out, _) = test.run(args, "").await;
            assert_eq!((code, out.as_str()), (0, expected));
        }
        let (_, out, _) = test.run(&["mobile", "on", "--json"], "").await;
        assert_eq!(
            json(&out),
            serde_json::json!({"enabled": true, "width": 390, "height": 844, "is_mobile": true})
        );

        for args in [
            ["eval", "--json", "code=1+1"],
            ["eval", "code=1+1", "--json"],
        ] {
            let (code, out, err) = test.run(&args, "").await;
            assert_eq!(code, 0, "{err}");
            assert_eq!(json(&out)["value"], "1+1|5000");
            assert_eq!(json(&out)["type"], "string");
        }
        let (_, out, _) = test
            .run(&["eval", "code=-1", "--timeout-ms", "100"], "")
            .await;
        assert_eq!(out, "-1|100\n");
        let (_, out, _) = test.run(&["eval", "code=-"], "const a = 1;").await;
        assert_eq!(out, "const a = 1;|5000\n");
        let (code, _, _) = test.run(&["eval", "code=-"], "  ").await;
        assert_eq!(code, 2);

        let (code, out, err) = test.run(&["eval", "code=undefined"], "").await;
        assert_eq!((code, out.as_str()), (0, "undefined\n"));
        assert!(err.contains("省略"), "{err}");

        let (code, out, err) = test.run(&["eval", "code=boom"], "").await;
        assert_eq!((code, out.as_str()), (1, ""));
        assert!(
            err.contains("Error: boom") && err.contains("at boom:1"),
            "{err}"
        );
        assert!(!err.contains("省略"), "{err}");
        let (code, out, err) = test.run(&["eval", "code=boom", "--json"], "").await;
        assert_eq!((code, out.as_str()), (1, ""));
        assert_eq!(
            json(&err),
            serde_json::json!({
                "code": "eval_error", "message": "Error: boom", "stack": "at boom:1",
                "truncated": false,
            })
        );
        let (_, _, err) = test.run(&["eval", "code=long"], "").await;
        assert!(err.contains("Error: cut") && err.contains("省略"), "{err}");
        let (_, _, err) = test.run(&["eval", "code=long", "--json"], "").await;
        assert_eq!(json(&err)["truncated"], true);
        let (code, _, err) = test.run(&["eval", "code=hidden"], "").await;
        assert_eq!(code, 1);
        assert!(err.contains("非表示"), "{err}");
    }

    #[tokio::test]
    async fn tells_not_running_from_disabled() {
        let test = setup();
        let (code, out, err) = test.run(&["mobile"], "").await;
        assert_eq!((code, out.as_str()), (3, ""));
        assert!(err.contains("起動していません"), "{err}");

        let _lock = acquire_running_lock(&test.lock).unwrap();
        let (code, _, err) = test.run(&["mobile"], "").await;
        assert_eq!(code, 3);
        assert!(err.contains("開発者 CLI がオフ"), "{err}");
    }
}
