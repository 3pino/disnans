use std::{
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    thread,
    time::{Duration, Instant},
};

use disnans_server::{
    state::SharedState,
    store::{messages, users},
    testing::DevServer,
};
use serde_json::Value;

const PROCESS_TIMEOUT: Duration = Duration::from_secs(10);

/// 開発モードのサーバー（一時ディレクトリ）。`addr`・`state` は DevServer のもの。
struct TestServer {
    dev: DevServer,
}

impl std::ops::Deref for TestServer {
    type Target = DevServer;
    fn deref(&self) -> &DevServer {
        &self.dev
    }
}

impl TestServer {
    async fn start(seed_messages: bool) -> Self {
        let dev = DevServer::start().await;
        if seed_messages {
            seed_history(&dev.state).await;
        }
        Self { dev }
    }

    async fn stop(self) {
        self.dev.stop().await;
    }
}

/// build() は既に定期掃除を起動している。テストデータの書き込みも
/// 本番の投稿や掃除と同じロックを通し、起動直後に競合させない。
async fn seed_history(state: &SharedState) {
    let _guard = state.write_lock().await;
    let (alice, _) = users::get_or_create(&state.pool, "alice", "Alice", None)
        .await
        .unwrap();
    let mut tx = state.pool.begin().await.unwrap();
    for (id, body) in [("msg-1", "first"), ("msg-2", "second"), ("msg-3", "third")] {
        messages::insert(
            &mut tx,
            &messages::MessageRow {
                id: id.into(),
                author_id: alice.id.clone(),
                reply_to: None,
                body: body.into(),
                created_at: 1,
                edited_at: None,
                bot_plugin: None,
                bot_name: None,
            },
        )
        .await
        .unwrap();
    }
    tx.commit().await.unwrap();
}

#[tokio::test]
async fn seeding_history_waits_for_the_server_write_lock() {
    let server = TestServer::start(false).await;
    {
        let guard = server.state.write_lock().await;
        let seed = seed_history(&server.state);
        tokio::pin!(seed);
        // 時間を空けて競合を避けるのではなく、ロック中は書けないことを確認する。
        assert!(
            tokio::time::timeout(Duration::from_millis(20), &mut seed)
                .await
                .is_err()
        );
        assert!(users::list(&server.state.pool).await.unwrap().is_empty());
        drop(guard);
        seed.await;
    }
    assert!(
        messages::get_row(&server.state.pool, "msg-3")
            .await
            .unwrap()
            .is_some()
    );
    server.stop().await;
}

fn isolated_command(root: &Path, args: &[&str]) -> Command {
    let config_dir = root.join("client-config");
    let data_dir = root.join("client-data");
    let xdg_config = root.join("xdg-config");
    let xdg_data = root.join("xdg-data");
    let appdata = root.join("appdata");
    let local_appdata = root.join("local-appdata");
    let home = root.join("home");
    let user_profile = root.join("user-profile");

    let mut command = Command::new(env!("CARGO_BIN_EXE_disnans"));
    command
        .args(args)
        .env("DISNANS_CLIENT_CONFIG_DIR", config_dir)
        .env("DISNANS_CLIENT_DATA_DIR", data_dir)
        .env("XDG_CONFIG_HOME", xdg_config)
        .env("XDG_DATA_HOME", xdg_data)
        .env("APPDATA", appdata)
        .env("LOCALAPPDATA", local_appdata)
        .env("HOME", home)
        .env("USERPROFILE", user_profile)
        .env_remove("DISNANS_DATA_DIR")
        .env_remove("DISNANS_DEV")
        .env_remove("PINOHUB_SERVER_URL")
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

fn run_cli(root: &Path, args: &[&str]) -> Output {
    let command = isolated_command(root, args);
    run_command(command, args)
}

async fn run_cli_async(root: PathBuf, args: Vec<String>) -> Output {
    tokio::task::spawn_blocking(move || {
        let args = args.iter().map(String::as_str).collect::<Vec<_>>();
        run_cli(&root, &args)
    })
    .await
    .unwrap()
}

fn cli_args(server: &TestServer, command: &[&str]) -> Vec<String> {
    let mut args = vec![
        "--server".into(),
        server.url(),
        "--dev-user".into(),
        "alice".into(),
    ];
    args.extend(command.iter().map(|arg| (*arg).to_owned()));
    args
}

fn assert_success_json(output: &Output) -> Value {
    assert!(
        output.status.success(),
        "exit={:?}, stdout={}, stderr={}",
        output.status.code(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        output.stderr.is_empty(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[tokio::test]
async fn me_messages_and_paging_use_an_isolated_dev_server() {
    let server = TestServer::start(true).await;
    let client = tempfile::tempdir().unwrap();

    let me = run_cli_async(
        client.path().to_owned(),
        cli_args(&server, &["me", "--json"]),
    )
    .await;
    assert_eq!(assert_success_json(&me)["login_name"], "alice");

    let messages = run_cli_async(
        client.path().to_owned(),
        cli_args(&server, &["messages", "--json", "--limit", "2"]),
    )
    .await;
    let messages = assert_success_json(&messages);
    assert_eq!(messages.as_array().unwrap().len(), 2);
    assert_eq!(messages[0]["body"], "second");
    assert_eq!(messages[1]["body"], "third");

    let before = run_cli_async(
        client.path().to_owned(),
        cli_args(
            &server,
            &["messages", "--json", "--limit", "10", "--before", "msg-3"],
        ),
    )
    .await;
    let before = assert_success_json(&before);
    assert_eq!(before.as_array().unwrap().len(), 2);
    assert_eq!(before[0]["body"], "first");
    assert_eq!(before[1]["body"], "second");

    server.stop().await;
}

/// `disnans dev` as a process, with the runtime folder of the test.
#[cfg(unix)]
async fn run_dev(root: &Path, args: &'static [&'static str], input: &'static str) -> Output {
    let root = root.to_owned();
    tokio::task::spawn_blocking(move || {
        let mut command = isolated_command(&root, args);
        command
            .env("XDG_RUNTIME_DIR", root.join("run"))
            .stdin(Stdio::piped());
        // The input is short enough for the pipe: write it all, then close
        let mut child = command.spawn().unwrap();
        std::io::Write::write_all(&mut child.stdin.take().unwrap(), input.as_bytes()).ok();
        child.wait_with_output().unwrap()
    })
    .await
    .unwrap()
}

#[cfg(unix)]
#[tokio::test]
async fn dev_talks_to_the_running_app_without_a_server() {
    use disnans_client_core::dev_ipc::{
        DevPayload, DevRequest, DevResponse, DevServer, DomMatch, DomMode, DomResult, Endpoint,
        EvalResult,
    };

    let client = tempfile::tempdir().unwrap();
    let socket = client.path().join("run/3pino-works/disnans/dev.sock");
    let server = DevServer::bind_at(Endpoint::from_path(socket), |request| {
        Box::pin(async move {
            match request {
                DevRequest::Dom { mode, .. } => {
                    let value = if mode == DomMode::Inner {
                        ""
                    } else {
                        "<main></main>"
                    };
                    DevResponse::success(DevPayload::Dom(DomResult {
                        total: 1,
                        returned: 1,
                        truncated: false,
                        truncated_bytes: false,
                        truncated_depth: false,
                        matches: vec![DomMatch {
                            present: true,
                            value: Some(value.into()),
                        }],
                    }))
                }
                DevRequest::Eval { code, .. } => {
                    DevResponse::success(DevPayload::Eval(EvalResult {
                        value_type: "string".into(),
                        json_serializable: true,
                        value: code.clone().into(),
                        display: code,
                        truncated: false,
                    }))
                }
                _ => DevResponse::err("window_hidden", "hidden"),
            }
        })
    })
    .await
    .unwrap();

    let human = run_dev(client.path(), &["dev", "dom", "main"], "").await;
    assert_eq!(human.status.code(), Some(0));
    assert_eq!(human.stdout, b"<main></main>\n");
    assert!(human.stderr.is_empty());
    let json = run_dev(
        client.path(),
        &[
            "dev",
            "dom",
            "main[data-test=dummy-secret]",
            "--json",
        ],
        "",
    )
    .await;
    let value = assert_success_json(&json);
    assert_eq!(value["total"], 1);
    assert!(value.get("selector").is_none());
    assert!(!String::from_utf8_lossy(&json.stdout).contains("dummy-secret"));
    let eval = run_dev(client.path(), &["dev", "eval", "-"], "1 + 1").await;
    assert_eq!(eval.stdout, b"1 + 1\n");
    let hidden = run_dev(client.path(), &["dev", "screenshot"], "").await;
    assert_eq!(hidden.status.code(), Some(1));
    assert!(hidden.stdout.is_empty());
    assert!(String::from_utf8_lossy(&hidden.stderr).contains("the window is hidden"));
    server.close().await;
}

#[test]
fn dom_argument_diagnostics_do_not_echo_the_input() {
    let client = tempfile::tempdir().unwrap();
    let output = run_cli(
        client.path(),
        &[
            "dev",
            "dom",
            "--max-bytes",
            "[data-secret=dummy-secret]",
        ],
    );
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
    let message = String::from_utf8_lossy(&output.stderr);
    assert!(message.contains("DOM"), "{message}");
    assert!(!message.contains("dummy-secret"), "{message}");
}

#[cfg(unix)]
#[tokio::test]
async fn dev_without_a_running_app_exits_3() {
    let client = tempfile::tempdir().unwrap();
    let output = run_dev(client.path(), &["dev", "mobile"], "").await;
    assert_eq!(output.status.code(), Some(3));
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8_lossy(&output.stderr).contains("Disnans is not running"));
}

#[test]
fn without_server_option_the_address_comes_from_pinohubs_development_variable() {
    let client = tempfile::tempdir().unwrap();
    let args = ["config", "show", "--json"];
    let mut command = isolated_command(client.path(), &args);
    command.env("PINOHUB_SERVER_URL", "100.64.0.1:8100/");
    let output = run_command(command, &args);
    assert_eq!(
        assert_success_json(&output)["server_url"],
        "http://100.64.0.1:8100/disnans"
    );
}

#[tokio::test]
async fn invalid_server_url_fails_on_stderr_without_stdout() {
    let client = tempfile::tempdir().unwrap();
    let output = run_cli_async(
        client.path().to_owned(),
        vec![
            "--server".into(),
            "not a URL".into(),
            "--dev-user".into(),
            "alice".into(),
            "me".into(),
            "--json".into(),
        ],
    )
    .await;
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
    assert!(!output.stderr.is_empty());
}

#[tokio::test]
async fn explicit_server_override_does_not_open_client_storage() {
    let server = TestServer::start(false).await;
    let client = tempfile::tempdir().unwrap();
    let not_a_directory = client.path().join("a-file-not-a-directory");
    std::fs::write(&not_a_directory, "unrelated user data").unwrap();
    let invalid_path = not_a_directory.clone();
    let client_root = client.path().to_owned();

    let args = cli_args(&server, &["me", "--json"]);
    let args_for_panic = args.clone();
    let output = tokio::task::spawn_blocking(move || {
        let mut command = Command::new(env!("CARGO_BIN_EXE_disnans"));
        command
            .args(&args)
            .env("DISNANS_CLIENT_CONFIG_DIR", &invalid_path)
            .env("DISNANS_CLIENT_DATA_DIR", &invalid_path)
            .env("XDG_CONFIG_HOME", client_root.join("xdg-config"))
            .env("XDG_DATA_HOME", client_root.join("xdg-data"))
            .env("APPDATA", client_root.join("appdata"))
            .env("LOCALAPPDATA", client_root.join("local-appdata"))
            .env("HOME", client_root.join("home"))
            .env("USERPROFILE", client_root.join("user-profile"))
            .env_remove("DISNANS_DATA_DIR")
            .env_remove("DISNANS_DEV")
            .current_dir(&client_root)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        // 共有設定の保存先が壊れていても、明示した接続先だけで読み取りできる契約。
        run_command(command, &args_for_panic)
    })
    .await
    .unwrap();
    assert_eq!(assert_success_json(&output)["login_name"], "alice");
    assert_eq!(
        std::fs::read_to_string(&not_a_directory).unwrap(),
        "unrelated user data"
    );

    server.stop().await;
}

fn run_command(mut command: Command, args: &[impl std::fmt::Debug]) -> Output {
    let mut child = command.spawn().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    thread::scope(|scope| {
        // Drain both pipes while waiting: a large history must not fill a pipe and deadlock.
        let out = scope.spawn(move || {
            let mut bytes = Vec::new();
            stdout.read_to_end(&mut bytes).unwrap();
            bytes
        });
        let err = scope.spawn(move || {
            let mut bytes = Vec::new();
            stderr.read_to_end(&mut bytes).unwrap();
            bytes
        });
        let start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    return Output {
                        status,
                        stdout: out.join().unwrap(),
                        stderr: err.join().unwrap(),
                    };
                }
                Ok(None) if start.elapsed() < PROCESS_TIMEOUT => {
                    thread::sleep(Duration::from_millis(10));
                }
                outcome => {
                    let _ = child.kill();
                    let _ = child.wait();
                    panic!("disnans process did not complete: {outcome:?}, args={args:?}");
                }
            }
        }
    })
}

#[tokio::test]
async fn plugin_publish_list_and_remove_keep_visibility_and_report_errors() {
    let server = TestServer::start(false).await;
    let client = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join("manifest.json"),
        r#"{"id":"dice","version":"1.0.0","name":"Dice"}"#,
    )
    .unwrap();
    std::fs::write(dir.path().join("main.js"), "export default {};").unwrap();
    let path = dir.path().to_str().unwrap().to_owned();
    let run = |extra: Vec<&str>| {
        let args = cli_args(&server, &extra);
        run_cli_async(client.path().to_owned(), args)
    };

    // 開発用フォルダ: 未設定は「未設定」、存在しないパスは 2、設定すると GUI と同じ prefs に入る。
    let shown = assert_success_json(&run(vec!["plugin", "devdir", "--json"]).await);
    assert!(shown["dir"].is_null());
    let empty = tempfile::tempdir().unwrap();
    let empty_path = empty.path().to_str().unwrap().to_owned();
    let bad = run(vec!["plugin", "devdir", "/no/such/dir"]).await;
    assert_eq!(bad.status.code(), Some(2));
    let set = assert_success_json(&run(vec!["plugin", "devdir", &empty_path, "--json"]).await);
    assert_eq!(set["dir"], empty_path.as_str());
    let shown = assert_success_json(&run(vec!["plugin", "devdir", "--json"]).await);
    assert_eq!(shown["dir"], empty_path.as_str());

    // --dry-run は送らない。
    let dry = assert_success_json(
        &run(vec![
            "plugin",
            "publish",
            "--dir",
            &path,
            "--dry-run",
            "--json",
        ])
        .await,
    );
    assert_eq!(
        (
            dry["id"].as_str(),
            dry["version"].as_str(),
            dry["published"].as_bool()
        ),
        (Some("dice"), Some("1.0.0"), Some(false))
    );
    let list = assert_success_json(&run(vec!["plugin", "list", "--json"]).await);
    assert!(list.as_array().unwrap().is_empty());

    // 新規は private 指定で配布し、指定なしで更新しても private のまま。
    let first = assert_success_json(
        &run(vec![
            "plugin",
            "publish",
            "--dir",
            &path,
            "--private",
            "--json",
        ])
        .await,
    );
    assert_eq!(first["visibility"], "private");
    std::fs::write(
        dir.path().join("manifest.json"),
        r#"{"id":"dice","version":"1.1.0","name":"Dice"}"#,
    )
    .unwrap();
    let second =
        assert_success_json(&run(vec!["plugin", "publish", "--dir", &path, "--json"]).await);
    assert_eq!(second["visibility"], "private");
    let list = assert_success_json(&run(vec!["plugin", "list", "--json"]).await);
    assert_eq!(list[0]["version"], "1.1.0");
    assert_eq!(list[0]["source"], "private");

    // main.js が無ければ接続前に使い方の誤り(2)。
    std::fs::remove_file(dir.path().join("main.js")).unwrap();
    let missing = run(vec!["plugin", "publish", "--dir", &path]).await;
    assert_eq!(missing.status.code(), Some(2));
    assert!(missing.stdout.is_empty());

    // id 指定: 開発用フォルダの manifest の id で引く。一覧には dev と配布済みの両方が出る。
    std::fs::write(dir.path().join("main.js"), "export default {};").unwrap();
    let base = tempfile::tempdir().unwrap();
    std::fs::create_dir(base.path().join("any-folder")).unwrap();
    for name in ["manifest.json", "main.js"] {
        std::fs::copy(
            dir.path().join(name),
            base.path().join("any-folder").join(name),
        )
        .unwrap();
    }
    let dev = base.path().to_str().unwrap().to_owned();
    assert_success_json(&run(vec!["plugin", "devdir", &dev, "--json"]).await);
    let by_id =
        assert_success_json(&run(vec!["plugin", "publish", "dice", "--dry-run", "--json"]).await);
    assert_eq!(by_id["id"], "dice");
    let unknown = run(vec!["plugin", "publish", "nope"]).await;
    assert_eq!(unknown.status.code(), Some(2));
    let list = assert_success_json(&run(vec!["plugin", "list", "--json"]).await);
    let sources: Vec<_> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["source"].as_str().unwrap())
        .collect();
    assert_eq!(sources, ["dev", "private"]);

    let removed = assert_success_json(&run(vec!["plugin", "remove", "dice", "--json"]).await);
    assert_eq!(removed["removed"], true);
    let again = run(vec!["plugin", "remove", "dice"]).await;
    assert_eq!(again.status.code(), Some(1));
    assert!(again.stdout.is_empty());

    server.stop().await;
}

#[tokio::test]
async fn files_commands_round_trip_and_guard_overwrites_and_folders() {
    let server = TestServer::start(false).await;
    let client = tempfile::tempdir().unwrap();
    let local = tempfile::tempdir().unwrap();
    let run = |extra: Vec<&str>| {
        let args = cli_args(&server, &extra);
        run_cli_async(client.path().to_owned(), args)
    };
    // 数 MB のファイル（ストリームで往復する）
    let big: Vec<u8> = (0..3_000_000u32).map(|i| (i % 251) as u8).collect();
    let src = local.path().join("big.bin");
    std::fs::write(&src, &big).unwrap();
    let src_s = src.to_str().unwrap().to_owned();

    let made = assert_success_json(&run(vec!["files", "mkdir", "docs", "--json"]).await);
    assert_eq!(made["kind"], "dir");
    let put = assert_success_json(&run(vec!["files", "put", &src_s, "docs/", "--json"]).await);
    assert_eq!(put["path"], "docs/big.bin");
    assert_eq!(put["size"], 3_000_000);

    // 既存は既定で拒否（2）、--force で上書き
    let again = run(vec!["files", "put", &src_s, "docs/big.bin"]).await;
    assert_eq!(again.status.code(), Some(2));
    assert_success_json(
        &run(vec![
            "files",
            "put",
            &src_s,
            "docs/big.bin",
            "--force",
            "--json",
        ])
        .await,
    );

    let ls = assert_success_json(&run(vec!["files", "ls", "docs", "--json"]).await);
    assert_eq!(ls["entries"][0]["name"], "big.bin");
    let root = assert_success_json(&run(vec!["files", "ls", "--json"]).await);
    assert!(
        root["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["name"] == "docs")
    );

    // 取得（ファイルへ・標準出力へ）
    let dest = local.path().join("out.bin");
    let dest_s = dest.to_str().unwrap().to_owned();
    let got = run(vec!["files", "get", "docs/big.bin", &dest_s]).await;
    assert!(got.status.success());
    assert_eq!(std::fs::read(&dest).unwrap(), big);
    let exists = run(vec!["files", "get", "docs/big.bin", &dest_s]).await;
    assert_eq!(exists.status.code(), Some(2));
    let stdout = run(vec!["files", "get", "docs/big.bin", "-"]).await;
    assert!(stdout.status.success());
    assert_eq!(stdout.stdout, big);
    let dir_get = run(vec!["files", "get", "docs", &dest_s, "--force"]).await;
    assert_eq!(dir_get.status.code(), Some(2));
    let missing = run(vec!["files", "get", "nope.txt", "-"]).await;
    assert_eq!(missing.status.code(), Some(1));

    // 移動・コピー・削除（フォルダは -r が必要）
    assert_success_json(
        &run(vec![
            "files",
            "cp",
            "docs/big.bin",
            "docs/copy.bin",
            "--json",
        ])
        .await,
    );
    let moved = assert_success_json(
        &run(vec![
            "files",
            "mv",
            "docs/copy.bin",
            "docs/moved.bin",
            "--json",
        ])
        .await,
    );
    assert_eq!(moved["path"], "docs/moved.bin");
    let exists = run(vec!["files", "cp", "docs/big.bin", "docs/moved.bin"]).await;
    assert_eq!(exists.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&exists.stderr).contains("--force"));
    assert_success_json(
        &run(vec![
            "files",
            "cp",
            "docs/big.bin",
            "docs/moved.bin",
            "--force",
            "--json",
        ])
        .await,
    );
    assert_eq!(
        run(vec!["files", "rm", "docs"]).await.status.code(),
        Some(2)
    );
    assert_eq!(run(vec!["files", "rm", ".."]).await.status.code(), Some(2));
    assert_success_json(&run(vec!["files", "rm", "docs/moved.bin", "--json"]).await);
    assert_eq!(
        run(vec!["files", "rm", "docs/moved.bin"])
            .await
            .status
            .code(),
        Some(1)
    );
    assert_success_json(&run(vec!["files", "rm", "docs", "-r", "--json"]).await);
}

#[tokio::test]
async fn files_commands_do_not_suggest_force_for_attachments() {
    let server = TestServer::start(false).await;
    let client = tempfile::tempdir().unwrap();
    let local = tempfile::tempdir().unwrap();
    let run = |extra: Vec<&str>| {
        let args = cli_args(&server, &extra);
        run_cli_async(client.path().to_owned(), args)
    };
    let src = local.path().join("a.txt");
    std::fs::write(&src, b"a").unwrap();
    let src_s = src.to_str().unwrap().to_owned();
    for path in ["attachments/a.txt", "attachments/b.txt"] {
        assert_success_json(&run(vec!["files", "put", &src_s, path, "--json"]).await);
    }

    let put = run(vec!["files", "put", &src_s, "attachments/a.txt"]).await;
    assert_eq!(put.status.code(), Some(2));
    let copy = run(vec![
        "files",
        "cp",
        "attachments/a.txt",
        "attachments/b.txt",
    ])
    .await;
    assert_eq!(copy.status.code(), Some(1));
    for output in [put, copy] {
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(!stderr.contains("--force"), "{stderr}");
    }
}

#[tokio::test]
async fn search_returns_newest_first_with_paging_and_checks_the_query_before_connecting() {
    let server = TestServer::start(true).await;
    let client = tempfile::tempdir().unwrap();
    let run = |extra: Vec<&str>| {
        let args = cli_args(&server, &extra);
        run_cli_async(client.path().to_owned(), args)
    };
    let found = assert_success_json(&run(vec!["search", "ir", "--json"]).await);
    let bodies: Vec<_> = found
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["body"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(bodies, ["third", "first"]);
    let one = assert_success_json(&run(vec!["search", "ir", "--limit", "1", "--json"]).await);
    assert_eq!(one.as_array().unwrap().len(), 1);
    let next = assert_success_json(&run(vec!["search", "ir", "--before", "msg-3", "--json"]).await);
    assert_eq!(next[0]["body"], "first");
    // 複数の語は AND
    let and = assert_success_json(&run(vec!["search", "ir", "th", "--json"]).await);
    assert_eq!(and.as_array().unwrap().len(), 1);
    // 一致なしは成功（空の配列 / 案内）
    assert_eq!(
        assert_success_json(&run(vec!["search", "zzzz", "--json"]).await),
        serde_json::json!([])
    );
    let human = run(vec!["search", "zzzz"]).await;
    assert!(human.status.success());
    assert!(String::from_utf8_lossy(&human.stdout).contains("no matching messages"));
    // 空・長すぎは接続前に 2
    assert_eq!(run(vec!["search", " "]).await.status.code(), Some(2));
    let long = "a".repeat(201);
    assert_eq!(run(vec!["search", &long]).await.status.code(), Some(2));
    server.stop().await;
}
