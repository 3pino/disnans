mod args;
mod attach;
mod dev;
mod files;
mod live;
mod output;
mod plugin;
mod send;
mod timefmt;
mod tui;
mod update;
#[cfg(any(windows, test))]
mod user_path;
mod watch;

use std::io::{self, Write};
use std::process::ExitCode;

use args::{Cli, Command, ConfigAction};
use clap::Parser;
use disnans_client_core::{
    ClientError, LocalStore, MessagesQuery, ReadFailure, RestClient, ServerUrl, StoreError,
    UrlError, WsError,
};

#[derive(Debug)]
enum CliError {
    Usage(String),
    Store(StoreError),
    Url(UrlError),
    Client(ClientError),
    /// REST API（プラグイン・共有フォルダ）の失敗（`unknown_outcome` は 4、通信失敗は 3、それ以外は 1）。
    Api(ReadFailure),
    Ws(WsError),
    Body(send::BodyError),
    /// サーバーが確実に未保存と示した拒否（終了コード1）。
    SendRejected {
        client_id: String,
        code: String,
        message: String,
    },
    /// 何も書き込む前に送信を断念した（終了コード1）。
    SendNotSent(String),
    /// 送信を試みた後で成否が分からない（終了コード4）。自動再送はしない。
    SendUnknown {
        client_id: Option<String>,
        detail: String,
    },
    /// 再接続が認証拒否などで終端になった（終了コード1）。
    WatchFailed {
        reason: String,
        http_status: Option<u16>,
    },
    /// サーバーがリアクションを拒否した（終了コード1）。
    ReactRejected {
        code: String,
        message: String,
    },
    /// リアクションの結果が不明（終了コード4）。自動再送はしない。
    ReactUnknown(String),
    /// Ctrl-C。送信前または watch の正常中断（終了コード130）。
    Interrupted,
    Json(serde_json::Error),
    Io(io::Error),
}

impl CliError {
    fn exit_code(&self) -> u8 {
        match self {
            Self::Usage(_) | Self::Url(_) | Self::Client(ClientError::InvalidDevUser) => 2,
            Self::Client(ClientError::Request(e)) if e.is_connect() || e.is_timeout() => 3,
            Self::Ws(WsError::InvalidUrl(_) | WsError::InvalidDevUser) => 2,
            Self::Ws(WsError::Connect(_) | WsError::Timeout) => 3,
            Self::Body(send::BodyError::Io(_)) => 1,
            Self::Body(_) => 2,
            Self::Api(f) => match f.code.as_str() {
                "unknown_outcome" => 4,
                "network" | "timeout" => 3,
                "invalid_request" => 2,
                _ => 1,
            },
            Self::SendUnknown { .. } | Self::ReactUnknown(_) => 4,
            Self::Interrupted => 130,
            _ => 1,
        }
    }
}

impl std::fmt::Display for CliError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Usage(e) => f.write_str(e),
            Self::Store(e) => write!(f, "{e}"),
            Self::Url(e) => write!(f, "{e}"),
            Self::Client(e) => write!(f, "{e}"),
            Self::Api(e) => write!(f, "{} ({}): {}", e.code, e.status.unwrap_or(0), e.message),
            Self::Ws(e) => write!(f, "{e}"),
            Self::Body(e) => write!(f, "{e}"),
            Self::SendRejected {
                client_id,
                code,
                message,
            } => write!(
                f,
                "サーバーが投稿を受け付けませんでした ({code}): {message} [client_id: {client_id}]"
            ),
            Self::SendNotSent(reason) => write!(f, "送信していません: {reason}"),
            Self::ReactRejected { code, message } => {
                write!(
                    f,
                    "サーバーがリアクションを受け付けませんでした ({code}): {message}"
                )
            }
            Self::ReactUnknown(detail) => write!(
                f,
                "リアクションの結果が不明です。再送していません。`disnans messages --json` で確認してください ({detail})"
            ),
            Self::SendUnknown { client_id, detail } => {
                f.write_str(
                    "送信結果が不明です。二重投稿を避けるため再送していません。`disnans messages` で確認してください",
                )?;
                if let Some(id) = client_id {
                    write!(f, " [client_id: {id}]")?;
                }
                write!(f, " ({detail})")
            }
            Self::WatchFailed {
                reason,
                http_status,
            } => {
                write!(f, "監視を続けられません: {reason}")?;
                if let Some(status) = http_status {
                    write!(f, " (HTTP {status})")?;
                }
                Ok(())
            }
            Self::Interrupted => f.write_str("中断しました"),
            Self::Json(e) => write!(f, "JSONを生成できませんでした: {e}"),
            Self::Io(e) => write!(f, "標準出力に書けませんでした: {e}"),
        }
    }
}

impl From<StoreError> for CliError {
    fn from(value: StoreError) -> Self {
        Self::Store(value)
    }
}
impl From<UrlError> for CliError {
    fn from(value: UrlError) -> Self {
        Self::Url(value)
    }
}
impl From<ClientError> for CliError {
    fn from(value: ClientError) -> Self {
        Self::Client(value)
    }
}
impl From<WsError> for CliError {
    fn from(value: WsError) -> Self {
        Self::Ws(value)
    }
}
impl From<send::BodyError> for CliError {
    fn from(value: send::BodyError) -> Self {
        Self::Body(value)
    }
}
impl From<serde_json::Error> for CliError {
    fn from(value: serde_json::Error) -> Self {
        Self::Json(value)
    }
}

fn resolve_server(
    override_url: Option<&str>,
    read_saved: impl FnOnce() -> Result<Option<String>, CliError>,
) -> Result<ServerUrl, CliError> {
    // --server は共有設定ファイルを開かず、読み込みも書き込みもしない。
    if let Some(input) = override_url {
        return Ok(ServerUrl::parse(input)?);
    }
    let saved = read_saved()?;
    let input = saved
        .as_deref()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            CliError::Usage("接続先が未設定です: disnans config set-server <URL>".into())
        })?;
    Ok(ServerUrl::parse(input)?)
}

/// The shared store. A move to `~/.3pino-works/` that did not succeed is reported.
fn open_store() -> Result<LocalStore, CliError> {
    let store = LocalStore::open_default()?;
    if let Some(notice) = store.notice() {
        eprintln!("disnans: {}", output::escape_human(notice));
    }
    Ok(store)
}

fn saved_server() -> Result<Option<String>, CliError> {
    Ok(open_store()?.server_url()?)
}

async fn run(cli: Cli) -> Result<String, CliError> {
    match cli.command {
        Command::Config {
            action: ConfigAction::SetServer { url },
        } => {
            let url = ServerUrl::parse(&url)?;
            open_store()?.set_server_url(Some(url.as_str()))?;
            Ok(format!("接続先: {}", output::escape_human(url.as_str())))
        }
        Command::Config {
            action: ConfigAction::Show(opts),
        } => {
            let saved = saved_server()?;
            if opts.json {
                Ok(output::json_value(
                    &serde_json::json!({ "server_url": saved }),
                )?)
            } else {
                Ok(saved
                    .as_deref()
                    .map_or_else(|| "未設定".to_owned(), output::escape_human))
            }
        }
        Command::Me(opts) => {
            let server = resolve_server(cli.server.as_deref(), saved_server)?;
            let me = RestClient::new(server, cli.dev_user.as_deref())?
                .me()
                .await?;
            if opts.json {
                Ok(output::json_value(&me)?)
            } else {
                Ok(output::human_user(&me))
            }
        }
        Command::Messages(opts) => {
            let server = resolve_server(cli.server.as_deref(), saved_server)?;
            let client = RestClient::new(server, cli.dev_user.as_deref())?;
            let messages = client
                .messages(&MessagesQuery {
                    before: opts.before,
                    limit: Some(opts.limit),
                })
                .await?;
            if opts.json {
                Ok(output::json_value(&messages)?)
            } else {
                let users = client.users().await?;
                Ok(output::human_messages(&messages, &users))
            }
        }
        Command::Search(opts) => {
            let query = opts.query_text();
            if query.trim().chars().count() > args::SEARCH_QUERY_MAX {
                return Err(CliError::Usage(format!(
                    "検索語は {} 文字までです",
                    args::SEARCH_QUERY_MAX
                )));
            }
            let server = resolve_server(cli.server.as_deref(), saved_server)?;
            let client = RestClient::new(server, cli.dev_user.as_deref())?;
            let found = client
                .search_messages(&disnans_client_core::MessageSearchQuery {
                    q: Some(query),
                    before: opts.before,
                    limit: Some(opts.limit),
                })
                .await?;
            if opts.json {
                Ok(output::json_value(&found)?)
            } else if found.is_empty() {
                Ok("一致するメッセージはありません".to_owned())
            } else {
                let users = client.users().await?;
                Ok(output::human_messages(&found, &users))
            }
        }
        Command::Send(args) => {
            let body = live::read_send_body(&args)?;
            let server = resolve_server(cli.server.as_deref(), saved_server)?;
            let ids =
                live::upload_attachments(&server, cli.dev_user.as_deref(), &args.attach).await?;
            live::send(
                server,
                cli.dev_user,
                body,
                ids,
                args.silent,
                args.reply_to,
                args.json,
            )
            .await
        }
        Command::React(args) => {
            let server = resolve_server(cli.server.as_deref(), saved_server)?;
            live::react(server, cli.dev_user, args, true).await
        }
        Command::Unreact(args) => {
            let server = resolve_server(cli.server.as_deref(), saved_server)?;
            live::react(server, cli.dev_user, args, false).await
        }
        Command::Plugin(action) => {
            let server = resolve_server(cli.server.as_deref(), saved_server)?;
            plugin::run(server, cli.dev_user.as_deref(), action).await
        }
        Command::Files(action) => {
            let server = resolve_server(cli.server.as_deref(), saved_server)?;
            files::run(server, cli.dev_user.as_deref(), action).await
        }
        Command::Update(args) => update::run(args).await,
        // `watch`, `tui` and `dev` handle output and exit codes themselves (called from `main`).
        Command::Watch(_) | Command::Tui | Command::Dev(_) => {
            Err(CliError::Usage("直接実行するコマンドです".into()))
        }
    }
}

fn report(
    result: Result<String, CliError>,
    stdout: &mut impl Write,
    stderr: &mut impl Write,
) -> u8 {
    match result {
        Ok(text) => match writeln!(stdout, "{text}") {
            Ok(()) => 0,
            // `head` 等へのパイプが閉じた場合は通常の終了とする。
            Err(e) if e.kind() == io::ErrorKind::BrokenPipe => 0,
            Err(e) => report_error(CliError::Io(e), stderr),
        },
        Err(e) => report_error(e, stderr),
    }
}

fn report_error(e: CliError, stderr: &mut impl Write) -> u8 {
    let _ = writeln!(stderr, "エラー: {}", output::escape_human(&e.to_string()));
    e.exit_code()
}

fn is_dev_dom(args: &[std::ffi::OsString]) -> bool {
    let mut words = args.iter().skip(1);
    for command in ["dev", "dom"] {
        loop {
            match words.next().and_then(|word| word.to_str()) {
                Some("--server" | "--dev-user") => {
                    words.next();
                }
                Some(word) if word.starts_with("--server=") || word.starts_with("--dev-user=") => {}
                Some(word) if word == command => break,
                _ => return false,
            }
        }
    }
    true
}

#[tokio::main]
async fn main() -> ExitCode {
    let argv: Vec<_> = std::env::args_os().collect();
    // インストーラーのフック専用。文書に載せないので、clap を通さない。
    #[cfg(windows)]
    if argv.get(1).is_some_and(|a| a == "__path") {
        return user_path::run(argv.get(2));
    }
    let cli = match Cli::try_parse_from(&argv) {
        Ok(cli) => cli,
        Err(error) if error.use_stderr() && is_dev_dom(&argv) => {
            // Clap normally prints the argument that failed to parse; it may contain a secret.
            eprintln!("エラー: DOM の指定が不正です");
            return ExitCode::from(2);
        }
        Err(error) => error.exit(),
    };
    // Reads only the running app, so no server URL is needed.
    if let Command::Dev(action) = &cli.command {
        return ExitCode::from(
            dev::run(
                action,
                &mut io::stdin().lock(),
                &mut io::stdout().lock(),
                &mut io::stderr().lock(),
            )
            .await,
        );
    }
    if let Command::Watch(opts) = &cli.command {
        let result = match resolve_server(cli.server.as_deref(), saved_server) {
            Ok(server) => live::watch(server, cli.dev_user.clone(), opts.json).await,
            Err(e) => Err(e),
        };
        return ExitCode::from(match result {
            Ok(()) => 0,
            Err(e) => report_error(e, &mut io::stderr().lock()),
        });
    }
    // `files get` は本文を逐次書くので、ここで直接扱う（標準出力を汚さない）。
    if let Command::Files(args::FilesAction::Get(opts)) = &cli.command {
        let result = match resolve_server(cli.server.as_deref(), saved_server) {
            Ok(server) => files::get(server, cli.dev_user.as_deref(), opts).await,
            Err(e) => Err(e),
        };
        return ExitCode::from(match result {
            Ok(()) => 0,
            Err(e) => report_error(e, &mut io::stderr().lock()),
        });
    }
    if matches!(cli.command, Command::Tui) {
        let result = match resolve_server(cli.server.as_deref(), saved_server) {
            Ok(server) => tui::run(server, cli.dev_user.clone()).await,
            Err(e) => Err(e),
        };
        return ExitCode::from(match result {
            Ok(()) => 0,
            Err(e) => report_error(e, &mut io::stderr().lock()),
        });
    }
    let result = run(cli).await;
    ExitCode::from(report(
        result,
        &mut io::stdout().lock(),
        &mut io::stderr().lock(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_usage_and_connection_failures_to_documented_exit_codes() {
        assert_eq!(CliError::Usage("未設定".into()).exit_code(), 2);
        assert_eq!(
            CliError::Url(ServerUrl::parse("").unwrap_err()).exit_code(),
            2
        );
        assert_eq!(CliError::Client(ClientError::InvalidDevUser).exit_code(), 2);
    }

    #[test]
    fn success_and_errors_never_mix_stdout_and_stderr() {
        let (mut out, mut err) = (Vec::new(), Vec::new());
        assert_eq!(
            report(Ok("{\"messages\":[]}".into()), &mut out, &mut err),
            0
        );
        assert_eq!(String::from_utf8(out).unwrap(), "{\"messages\":[]}\n");
        assert!(err.is_empty());

        let (mut out, mut err) = (Vec::new(), Vec::new());
        let failure = CliError::Usage("接続先なし\u{1b}[2J".into());
        assert_eq!(report(Err(failure), &mut out, &mut err), 2);
        assert!(out.is_empty());
        assert_eq!(
            String::from_utf8(err).unwrap(),
            "エラー: 接続先なし\\u{1B}[2J\n"
        );
    }

    #[test]
    fn missing_saved_server_fails_instead_of_using_localhost() {
        let temp = tempfile::tempdir().unwrap();
        let store = LocalStore::open_at(temp.path()).unwrap();
        assert!(matches!(
            resolve_server(None, || Ok(store.server_url()?)),
            Err(CliError::Usage(_))
        ));
        assert_eq!(
            resolve_server(Some("100.64.0.1:8080"), || {
                panic!("--server must not access shared storage")
            })
            .unwrap()
            .as_str(),
            "http://100.64.0.1:8080"
        );
        assert!(store.server_url().unwrap().is_none());
    }
}
