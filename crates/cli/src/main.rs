mod args;
mod attach;
mod dev;
mod files;
mod invoked;
mod live;
mod output;
mod plugin;
mod plugin_dev;
mod send;
mod server;
mod timefmt;
mod tui;
mod update;
#[cfg(any(windows, test))]
mod user_path;
mod watch;

use std::io::{self, Write};
use std::process::ExitCode;
use std::sync::OnceLock;

use args::{Cli, Command, ConfigAction, PluginAction};
use clap::Parser;
use disnans_client_core::{
    ClientError, MessagesQuery, ReadFailure, RestClient, ServerUrl, StoreError, UrlError, WsError,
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
                "the server rejected the message ({code}): {message} [client_id: {client_id}]"
            ),
            Self::SendNotSent(reason) => write!(f, "{reason}"),
            Self::ReactRejected { code, message } => {
                write!(f, "the server rejected the reaction ({code}): {message}")
            }
            Self::ReactUnknown(detail) => write!(
                f,
                "reaction result unknown, not resent; check with {} ({detail})",
                invoked::runnable("`3pino-works disnans messages --json`")
            ),
            Self::SendUnknown { client_id, detail } => {
                write!(
                    f,
                    "send result unknown, not resent to avoid a double post; check with {}",
                    invoked::runnable("`3pino-works disnans messages`")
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
                write!(f, "cannot keep watching: {reason}")?;
                if let Some(status) = http_status {
                    write!(f, " (HTTP {status})")?;
                }
                Ok(())
            }
            Self::Interrupted => f.write_str("interrupted"),
            Self::Json(e) => write!(f, "cannot write JSON: {e}"),
            Self::Io(e) => write!(f, "cannot read or write: {e}"),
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

/// What keeps pinohub from being used, when the address of its file is used instead. Told with a
/// failure to connect.
static PINOHUB_STATE: OnceLock<&str> = OnceLock::new();

/// `--server`, else the server pinohub holds ([`server`]).
fn resolve_server(
    override_url: Option<&str>,
    ask_pinohub: impl FnOnce() -> pinohub_link::Server,
    saved: impl FnOnce() -> Option<String>,
) -> Result<server::Found, CliError> {
    // With --server, pinohub is not asked.
    if let Some(input) = override_url {
        return Ok(server::Found {
            url: ServerUrl::parse(input)?,
            state: None,
        });
    }
    server::choose(&ask_pinohub(), saved).map_err(|e| match e {
        server::PinohubError::State(state) => CliError::Usage(state.into()),
        server::PinohubError::Url(e) => CliError::Url(e),
    })
}

fn server_of(override_url: Option<&str>) -> Result<ServerUrl, CliError> {
    let found = resolve_server(
        override_url,
        server::ask_pinohub,
        pinohub_link::config::server_url,
    )?;
    if let Some(state) = found.state {
        // Set once: a command resolves its server one time
        let _ = PINOHUB_STATE.set(state);
    }
    Ok(found.url)
}

async fn run(cli: Cli) -> Result<String, CliError> {
    match cli.command {
        Command::Config {
            action: ConfigAction::Show(opts),
        } => {
            let server = server_of(cli.server.as_deref())?;
            if opts.json {
                Ok(output::json_value(
                    &serde_json::json!({ "server_url": server.as_str() }),
                )?)
            } else {
                Ok(output::escape_human(server.as_str()))
            }
        }
        Command::Me(opts) => {
            let server = server_of(cli.server.as_deref())?;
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
            let server = server_of(cli.server.as_deref())?;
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
                    "a search query is at most {} characters",
                    args::SEARCH_QUERY_MAX
                )));
            }
            let server = server_of(cli.server.as_deref())?;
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
                Ok("no matching messages".to_owned())
            } else {
                let users = client.users().await?;
                Ok(output::human_messages(&found, &users))
            }
        }
        Command::Send(args) => {
            let body = live::read_send_body(&args)?;
            let server = server_of(cli.server.as_deref())?;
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
            let server = server_of(cli.server.as_deref())?;
            live::react(server, cli.dev_user, args, true).await
        }
        Command::Unreact(args) => {
            let server = server_of(cli.server.as_deref())?;
            live::react(server, cli.dev_user, args, false).await
        }
        // These two need no server
        Command::Plugin(PluginAction::Guide(args)) => Ok(plugin_dev::guide_text(
            args.chapter,
            invoked::pinohub_commands(),
        )),
        Command::Plugin(PluginAction::New(args)) if args.dir.is_some() => {
            let dir = args.dir.clone().unwrap_or_default();
            plugin::new(&args, &dir)
        }
        Command::Plugin(action) => {
            let server = server_of(cli.server.as_deref())?;
            plugin::run(server, cli.dev_user.as_deref(), action).await
        }
        Command::Files(action) => {
            let server = server_of(cli.server.as_deref())?;
            files::run(server, cli.dev_user.as_deref(), action).await
        }
        Command::Update(args) => update::run(args).await,
        // `watch`, `tui` and `dev` handle output and exit codes themselves (called from `main`).
        Command::Watch(_) | Command::Tui | Command::Dev(_) => {
            Err(CliError::Usage("this command is run directly".into()))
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
    let _ = writeln!(stderr, "error: {}", output::escape_human(&e.to_string()));
    let code = e.exit_code();
    if code == 3
        && let Some(state) = PINOHUB_STATE.get()
    {
        let _ = writeln!(stderr, "error: {state}");
    }
    code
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
            eprintln!("error: invalid DOM arguments");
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
        let result = match server_of(cli.server.as_deref()) {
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
        let result = match server_of(cli.server.as_deref()) {
            Ok(server) => files::get(server, cli.dev_user.as_deref(), opts).await,
            Err(e) => Err(e),
        };
        return ExitCode::from(match result {
            Ok(()) => 0,
            Err(e) => report_error(e, &mut io::stderr().lock()),
        });
    }
    if matches!(cli.command, Command::Tui) {
        let result = match server_of(cli.server.as_deref()) {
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
            "error: 接続先なし\\u{1B}[2J\n"
        );
    }

    #[test]
    fn without_an_address_from_pinohub_it_fails_instead_of_using_localhost() {
        assert!(matches!(
            resolve_server(None, pinohub_link::Server::absent, || None),
            Err(CliError::Usage(_))
        ));
        let given = resolve_server(
            Some("100.64.0.1:8080"),
            || panic!("--server must not ask pinohub"),
            || panic!("--server must not read pinohub's file"),
        )
        .unwrap();
        assert_eq!(given.url.as_str(), "http://100.64.0.1:8080");
    }
}
