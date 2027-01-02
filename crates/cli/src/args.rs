use clap::{Args, Parser, Subcommand};
use disnans_client_core::dev_ipc::{
    DEFAULT_EVAL_TIMEOUT_MS, DEFAULT_LIMIT, DEFAULT_MAX_BYTES, DevRequest, DomMode,
    MAX_ALLOWED_BYTES, MAX_ALLOWED_DEPTH, MAX_ALLOWED_LIMIT, MAX_EVAL_TIMEOUT_MS,
    MIN_EVAL_TIMEOUT_MS,
};

/// Command line client of Disnans.
#[derive(Debug, Parser)]
#[command(name = "disnans", version, about, arg_required_else_help = true)]
#[command(after_help = "To make a plugin (also for AI agents): read `3pino-works disnans plugin guide`.")]
pub struct Cli {
    /// The server to use, for development. Pinohub's server when omitted.
    #[arg(long, global = true, value_name = "URL")]
    pub server: Option<String>,

    /// The user, on a development server with PINO_DEV=1 (not saved).
    #[arg(long, global = true, value_name = "LOGIN_NAME", value_parser = dev_user)]
    pub dev_user: Option<String>,

    #[command(subcommand)]
    pub command: Command,
}

#[derive(Debug, Subcommand)]
pub enum Command {
    /// Check which server is used.
    Config {
        #[command(subcommand)]
        action: ConfigAction,
    },
    /// Show your account.
    Me(JsonOption),
    /// Show the history of the main chat (oldest first).
    Messages(MessagesArgs),
    /// Search messages (newest first; those with all the words).
    Search(SearchArgs),
    /// Post to the main chat. Never resends by itself.
    Send(SendArgs),
    /// Add a reaction to a message. Never resends by itself.
    React(ReactArgs),
    /// Remove your reaction. Never resends by itself.
    Unreact(ReactArgs),
    /// Keep printing new, edited and deleted messages of the main chat.
    Watch(JsonOption),
    /// Open the terminal screen (TUI) of the main chat.
    Tui,
    /// Publish, list and remove plugins and themes.
    #[command(subcommand)]
    Plugin(PluginAction),
    /// Work with the files of the shared folder.
    #[command(subcommand)]
    Files(FilesAction),
    /// Check for a new version and install it (GitHub Releases).
    Update(UpdateArgs),
    /// Control a running desktop app (for developers).
    #[command(subcommand)]
    Dev(DevAction),
}

#[derive(Debug, Subcommand)]
pub enum DevAction {
    /// Save the app's screen as a PNG.
    Screenshot(ScreenshotArgs),
    /// Switch the mobile layout.
    Mobile(MobileArgs),
    /// Get the elements which match a CSS selector.
    Dom(DomArgs),
    /// Run JavaScript.
    Eval(EvalArgs),
    /// Show the warnings, errors and plugin output of the app since it started.
    Logs(JsonOption),
}

#[derive(Debug, Args)]
pub struct ScreenshotArgs {
    /// Where to save. disnans-<date and time>.png when omitted.
    #[arg(value_name = "PATH")]
    pub path: Option<std::path::PathBuf>,

    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum Switch {
    On,
    Off,
}

#[derive(Debug, Args)]
pub struct MobileArgs {
    /// Shown when omitted.
    pub action: Option<Switch>,

    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
#[command(group = clap::ArgGroup::new("mode"))]
pub struct DomArgs {
    /// CSS selector.
    #[arg(value_name = "SELECTOR", value_parser = non_empty)]
    pub selector: String,

    /// Get every element which matches.
    #[arg(long)]
    pub all: bool,

    /// The text.
    #[arg(long, group = "mode")]
    pub text: bool,

    /// The innerHTML.
    #[arg(long, group = "mode")]
    pub inner: bool,

    /// The value of an attribute.
    #[arg(long, group = "mode", value_name = "NAME", value_parser = non_empty, allow_hyphen_values = true)]
    pub attr: Option<String>,

    /// The computed value of a CSS property.
    #[arg(long, group = "mode", value_name = "PROP", value_parser = non_empty, allow_hyphen_values = true)]
    pub css: Option<String>,

    /// How many elements match.
    #[arg(long, group = "mode", conflicts_with_all = ["all", "max_depth", "max_bytes", "limit"])]
    pub count: bool,

    /// How deep to go into descendants (0 to 128).
    #[arg(long, value_name = "N", value_parser = depth_arg, conflicts_with_all = ["text", "attr", "css"])]
    pub max_depth: Option<usize>,

    /// The most bytes to print (1 to 2097152, default 131072).
    #[arg(long, value_name = "N", value_parser = max_bytes_arg)]
    pub max_bytes: Option<usize>,

    /// The most elements to get (1 to 200, default 20).
    #[arg(long, value_name = "N", value_parser = limit_arg)]
    pub limit: Option<usize>,

    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct EvalArgs {
    /// JavaScript. - reads the input.
    #[arg(value_name = "CODE", value_parser = non_empty, allow_hyphen_values = true)]
    pub code: String,

    /// How long to wait in milliseconds (100 to 30000).
    #[arg(long, value_name = "N", default_value_t = DEFAULT_EVAL_TIMEOUT_MS,
          value_parser = clap::value_parser!(u64).range(MIN_EVAL_TIMEOUT_MS..=MAX_EVAL_TIMEOUT_MS))]
    pub timeout_ms: u64,

    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

fn non_empty(value: &str) -> Result<String, String> {
    if value.trim().is_empty() {
        Err("empty".to_owned())
    } else {
        Ok(value.to_owned())
    }
}

impl DomArgs {
    pub fn request(&self) -> DevRequest {
        let mode = if self.text {
            DomMode::Text
        } else if self.inner {
            DomMode::Inner
        } else if let Some(name) = &self.attr {
            DomMode::Attr { name: name.clone() }
        } else if let Some(prop) = &self.css {
            DomMode::Css { prop: prop.clone() }
        } else if self.count {
            DomMode::Count
        } else {
            DomMode::Outer
        };
        DevRequest::Dom {
            selector: self.selector.clone(),
            mode,
            all: self.all,
            max_depth: self.max_depth,
            max_bytes: self.max_bytes.unwrap_or(DEFAULT_MAX_BYTES),
            limit: self.limit.unwrap_or(DEFAULT_LIMIT),
        }
    }
}

fn bounded(value: &str, min: usize, max: usize) -> Result<usize, String> {
    value
        .parse()
        .ok()
        .filter(|n| (min..=max).contains(n))
        .ok_or_else(|| format!("not an integer from {min} to {max}"))
}

fn depth_arg(value: &str) -> Result<usize, String> {
    bounded(value, 0, MAX_ALLOWED_DEPTH)
}

fn max_bytes_arg(value: &str) -> Result<usize, String> {
    bounded(value, 1, MAX_ALLOWED_BYTES)
}

fn limit_arg(value: &str) -> Result<usize, String> {
    bounded(value, 1, MAX_ALLOWED_LIMIT)
}

#[derive(Debug, Subcommand)]
pub enum FilesAction {
    /// List a folder, or show the entry of a file.
    Ls(FilesLsArgs),
    /// Get a file (`-` writes it to stdout).
    Get(FilesGetArgs),
    /// Send a local file (`--force` overwrites).
    Put(FilesPutArgs),
    /// Remove (a folder needs `-r`).
    Rm(FilesRmArgs),
    /// Move or rename (TO is the new path itself).
    Mv(FilesMoveArgs),
    /// Copy (TO is the new path itself; attachments can be copied too).
    Cp(FilesMoveArgs),
    /// Create a folder (its parent must exist).
    Mkdir(FilesMkdirArgs),
}

#[derive(Debug, Args)]
pub struct FilesLsArgs {
    /// Path in the shared folder. The top when omitted.
    pub path: Option<String>,
    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct FilesGetArgs {
    /// Path of the file to get.
    pub path: String,
    /// Where to save; a folder gets the file inside, `-` is stdout. The same name here when omitted.
    pub dest: Option<String>,
    /// Overwrite an existing local file.
    #[arg(long)]
    pub force: bool,
}

#[derive(Debug, Args)]
pub struct FilesPutArgs {
    /// Local file to send.
    pub local: std::path::PathBuf,
    /// Path in the shared folder; a folder gets the file inside. The same name at the top when omitted.
    pub path: Option<String>,
    /// Overwrite an existing file (the server refuses to overwrite an attachment).
    #[arg(long)]
    pub force: bool,
    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct FilesRmArgs {
    pub path: String,
    /// Remove a folder with its contents.
    #[arg(short = 'r', long)]
    pub recursive: bool,
    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct FilesMoveArgs {
    pub from: String,
    pub to: String,
    /// Overwrite a file of the same name (the server refuses to overwrite a folder or an attachment).
    #[arg(long)]
    pub force: bool,
    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct FilesMkdirArgs {
    pub path: String,
    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Subcommand)]
pub enum PluginAction {
    /// How to make a plugin. Read this first.
    Guide(PluginGuideArgs),
    /// Make a plugin from a template, in the dev folder.
    New(PluginNewArgs),
    /// Publish the plugin of a directory (updates the same id).
    Publish(PluginPublishArgs),
    /// List plugins and themes, both in the dev folder and published.
    List(PluginListArgs),
    /// Remove a plugin or theme.
    Remove(PluginRemoveArgs),
    /// Show or set the dev folder (`pluginsDevDir` of this device, as in the GUI settings).
    Devdir(PluginDevdirArgs),
}

#[derive(Debug, Args)]
pub struct PluginGuideArgs {
    /// A chapter of the documents. The way to start is shown when omitted.
    pub chapter: Option<crate::plugin_dev::Chapter>,
}

#[derive(Debug, Args)]
pub struct PluginNewArgs {
    /// The id: 2 to 32 of a-z, 0-9 and -.
    pub id: String,

    /// The folder to make, instead of <dev folder>/<id>.
    #[arg(long, value_name = "PATH")]
    pub dir: Option<std::path::PathBuf>,

    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct PluginListArgs {
    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct PluginPublishArgs {
    /// Id of the plugin, as in its manifest.json in the dev folder.
    #[arg(required_unless_present = "dir", conflicts_with = "dir")]
    pub id: Option<String>,

    /// The directory with manifest.json, instead of an id.
    #[arg(long, value_name = "PATH")]
    pub dir: Option<std::path::PathBuf>,

    /// Publish for yourself only.
    #[arg(long, conflicts_with = "public")]
    pub private: bool,

    /// Publish for everyone. Without this or --private, the current visibility is kept (new: public).
    #[arg(long)]
    pub public: bool,

    /// Only show what would be published.
    #[arg(long)]
    pub dry_run: bool,

    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct PluginDevdirArgs {
    /// The folder to set (saved as an absolute path). The current one is shown when omitted.
    #[arg(value_name = "PATH", conflicts_with = "clear")]
    pub path: Option<std::path::PathBuf>,

    /// Unset the folder.
    #[arg(long)]
    pub clear: bool,

    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct PluginRemoveArgs {
    /// Id of the plugin or theme to remove.
    pub id: String,

    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct UpdateArgs {
    /// Only check, do not install.
    #[arg(long)]
    pub check: bool,
}

#[derive(Debug, Args)]
pub struct ReactArgs {
    /// Id of the message.
    #[arg(value_name = "MESSAGE_ID")]
    pub message_id: String,

    /// Emoji (e.g. 👍).
    #[arg(value_name = "EMOJI", value_parser = emoji_arg)]
    pub emoji: String,

    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

/// 空・制御文字・長すぎるものは接続前に断る（細かい判定はサーバーが行う）。
fn emoji_arg(value: &str) -> Result<String, String> {
    if value.trim().is_empty() || value.len() > 64 || value.chars().any(char::is_control) {
        return Err("an emoji is 1 to 64 bytes, without control characters".into());
    }
    Ok(value.to_owned())
}

#[derive(Debug, Args)]
pub struct SendArgs {
    /// The text to post. It stays in the process list and shell history: use --stdin for secrets or long text.
    #[arg(
        value_name = "TEXT",
        conflicts_with = "stdin",
        required_unless_present_any = ["stdin", "attach"]
    )]
    pub text: Option<String>,

    /// A file to attach (repeatable). Uploaded first; the text may be empty.
    #[arg(long, value_name = "FILE")]
    pub attach: Vec<std::path::PathBuf>,

    /// Read the text from stdin until its end.
    #[arg(long)]
    pub stdin: bool,

    /// Post without notifying.
    #[arg(long)]
    pub silent: bool,

    /// Id of the message to reply to.
    #[arg(long, value_name = "MESSAGE_ID")]
    pub reply_to: Option<String>,

    /// Print message_id and client_id as JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Subcommand)]
pub enum ConfigAction {
    /// Show the server in use.
    Show(JsonOption),
}

#[derive(Debug, Args)]
pub struct JsonOption {
    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct MessagesArgs {
    /// How many to read (1 to 200).
    #[arg(long, default_value_t = 50, value_parser = clap::value_parser!(u32).range(1..=200))]
    pub limit: u32,

    /// Read the messages older than this id.
    #[arg(long, value_name = "MESSAGE_ID", value_parser = nonempty)]
    pub before: Option<String>,

    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct SearchArgs {
    /// Words to find, all of them, ignoring case (up to 200 characters).
    #[arg(value_name = "QUERY", required = true, num_args = 1.., value_parser = nonempty_query)]
    pub query: Vec<String>,

    /// How many to read (1 to 200).
    #[arg(long, default_value_t = 50, value_parser = clap::value_parser!(u32).range(1..=200))]
    pub limit: u32,

    /// Find older results: give the last id of the previous ones.
    #[arg(long, value_name = "MESSAGE_ID", value_parser = nonempty)]
    pub before: Option<String>,

    /// Print JSON.
    #[arg(long)]
    pub json: bool,
}

impl SearchArgs {
    pub fn query_text(&self) -> String {
        self.query.join(" ")
    }
}

/// サーバーはこれを超えると `query_too_long`
pub const SEARCH_QUERY_MAX: usize = 200;

fn nonempty_query(value: &str) -> Result<String, String> {
    if value.trim().is_empty() {
        Err("the search query is empty".to_owned())
    } else {
        Ok(value.to_owned())
    }
}

fn dev_user(value: &str) -> Result<String, String> {
    if value.trim().is_empty() || value.chars().any(char::is_control) {
        Err("the dev user is empty or has control characters".to_owned())
    } else {
        Ok(value.to_owned())
    }
}

fn nonempty(value: &str) -> Result<String, String> {
    if value.trim().is_empty() {
        Err("the message id is empty".to_owned())
    } else {
        Ok(value.to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::error::ErrorKind;

    #[test]
    fn reads_global_options_before_and_after_command() {
        let before =
            Cli::try_parse_from(["disnans", "--server", "100.1.2.3:8080", "me", "--json"]).unwrap();
        assert_eq!(before.server.as_deref(), Some("100.1.2.3:8080"));
        assert!(matches!(
            before.command,
            Command::Me(JsonOption { json: true })
        ));

        let after = Cli::try_parse_from([
            "disnans",
            "messages",
            "--limit",
            "200",
            "--dev-user",
            "alice",
        ])
        .unwrap();
        assert_eq!(after.dev_user.as_deref(), Some("alice"));
        assert!(matches!(
            after.command,
            Command::Messages(MessagesArgs { limit: 200, .. })
        ));
    }

    #[test]
    fn rejects_out_of_range_and_empty_before() {
        for args in [
            vec!["disnans", "messages", "--limit", "0"],
            vec!["disnans", "messages", "--limit", "201"],
            vec!["disnans", "messages", "--before", ""],
        ] {
            assert!(Cli::try_parse_from(args).is_err());
        }
    }

    #[test]
    fn rejects_empty_and_control_character_dev_users() {
        for user in ["", "  ", "alice\r\nbob", "a\u{1b}[2J"] {
            assert!(Cli::try_parse_from(["disnans", "--dev-user", user, "me"]).is_err());
        }
    }

    #[test]
    fn advertises_only_implemented_commands() {
        assert!(matches!(
            Cli::try_parse_from(["disnans", "tui"]).unwrap().command,
            Command::Tui
        ));
        let error = Cli::try_parse_from(["disnans", "threads"]).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::InvalidSubcommand);
    }

    #[test]
    fn send_requires_exactly_one_body_source() {
        assert!(Cli::try_parse_from(["disnans", "send"]).is_err());
        assert!(Cli::try_parse_from(["disnans", "send", "本文", "--stdin"]).is_err());
        let inline =
            Cli::try_parse_from(["disnans", "send", "本文", "--silent", "--json"]).unwrap();
        assert!(matches!(
            inline.command,
            Command::Send(SendArgs { text: Some(ref t), stdin: false, silent: true, json: true, .. }) if t == "本文"
        ));
        let stdin = Cli::try_parse_from(["disnans", "send", "--stdin"]).unwrap();
        assert!(matches!(
            stdin.command,
            Command::Send(SendArgs {
                text: None,
                stdin: true,
                ..
            })
        ));
    }

    #[test]
    fn react_unreact_and_reply_to_parse_and_reject_bad_emoji() {
        let react = Cli::try_parse_from(["disnans", "react", "m1", "👍", "--json"]).unwrap();
        assert!(matches!(
            react.command,
            Command::React(ReactArgs { ref message_id, ref emoji, json: true }) if message_id == "m1" && emoji == "👍"
        ));
        assert!(matches!(
            Cli::try_parse_from(["disnans", "unreact", "m1", "🔥"])
                .unwrap()
                .command,
            Command::Unreact(_)
        ));
        assert!(Cli::try_parse_from(["disnans", "react", "m1", ""]).is_err());
        assert!(Cli::try_parse_from(["disnans", "react", "m1"]).is_err());
        let send = Cli::try_parse_from(["disnans", "send", "--reply-to", "m9", "返信"]).unwrap();
        assert!(matches!(
            send.command,
            Command::Send(SendArgs { reply_to: Some(ref r), .. }) if r == "m9"
        ));
    }

    #[test]
    fn watch_accepts_json_flag_and_no_thread_options() {
        let watch = Cli::try_parse_from(["disnans", "watch", "--json"]).unwrap();
        assert!(matches!(
            watch.command,
            Command::Watch(JsonOption { json: true })
        ));
        assert!(Cli::try_parse_from(["disnans", "watch", "--thread", "x"]).is_err());
        assert!(Cli::try_parse_from(["disnans", "send", "--thread", "x", "a"]).is_err());
    }

    fn dev(args: &[&str]) -> Result<DevAction, clap::Error> {
        let args = ["disnans", "dev"].iter().chain(args);
        Cli::try_parse_from(args).map(|cli| match cli.command {
            Command::Dev(action) => action,
            other => panic!("not dev: {other:?}"),
        })
    }

    #[test]
    fn dev_parses_every_subcommand() {
        assert!(matches!(
            dev(&["screenshot"]),
            Ok(DevAction::Screenshot(ScreenshotArgs {
                path: None,
                json: false
            }))
        ));
        assert!(matches!(
            dev(&["screenshot", "a = b.png", "--json"]),
            Ok(DevAction::Screenshot(ScreenshotArgs { path: Some(path), json: true }))
                if path == std::path::Path::new("a = b.png")
        ));
        for (args, expected) in [
            (&["mobile"][..], None),
            (&["mobile", "on"], Some(Switch::On)),
            (&["mobile", "off", "--json"], Some(Switch::Off)),
        ] {
            assert!(matches!(dev(args), Ok(DevAction::Mobile(m)) if m.action == expected));
        }
        let request = |args: &[&str]| match dev(args) {
            Ok(DevAction::Dom(dom)) => dom.request(),
            other => panic!("not dom: {other:?}"),
        };
        for (flags, expected) in [
            (&[][..], DomMode::Outer),
            (&["--text"], DomMode::Text),
            (&["--inner"], DomMode::Inner),
            (&["--attr", "-x"], DomMode::Attr { name: "-x".into() }),
            (&["--css", "--accent"], DomMode::Css { prop: "--accent".into() }),
            (&["--css=--accent"], DomMode::Css { prop: "--accent".into() }),
            (&["--count"], DomMode::Count),
        ] {
            let mut args = vec!["dom", "a[href=\"x=y z\"]", "--json"];
            args.extend_from_slice(flags);
            assert!(matches!(request(&args), DevRequest::Dom { selector, mode, all: false, .. }
                if selector == "a[href=\"x=y z\"]" && mode == expected));
        }
        assert!(matches!(
            request(&["dom", "p", "--all", "--limit", "2", "--max-depth", "1"]),
            DevRequest::Dom { all: true, limit: 2, max_depth: Some(1), .. }
        ));
        for code in [&["eval", "--json", "1 === 1"][..], &["eval", "1 === 1", "--json"]] {
            assert!(matches!(
                dev(code),
                Ok(DevAction::Eval(e)) if e.code == "1 === 1" && e.json && e.timeout_ms == 5000
            ));
        }
        for code in ["-1", "-", "code=1"] {
            assert!(matches!(dev(&["eval", code]), Ok(DevAction::Eval(e)) if e.code == code));
        }
    }

    #[test]
    fn dev_rejects_bad_values_and_exclusive_flags() {
        for bad in [
            &["dom"][..],
            &["dom", " "],
            &["dom", "p", "a"],
            &["dom", "p", "--all", "--all"],
            &["dom", "p", "--attr", ""],
            &["dom", "p", "--attr", "a", "--inner"],
            &["dom", "p", "--attr", "a", "--css", "b"],
            &["dom", "p", "--count", "--text"],
            &["dom", "p", "--count", "--all"],
            &["dom", "p", "--count", "--max-depth", "1"],
            &["dom", "p", "--count", "--max-bytes", "1"],
            &["dom", "p", "--count", "--limit", "1"],
            &["dom", "p", "--text", "--max-depth", "1"],
            &["dom", "p", "--attr", "a", "--max-depth", "1"],
            &["dom", "p", "--css", "a", "--max-depth", "1"],
            &["dom", "p", "--max-depth", "129"],
            &["dom", "p", "--max-bytes", "0"],
            &["dom", "p", "--max-bytes", "2097153"],
            &["dom", "p", "--limit", "201"],
            &["mobile", "toggle"],
            &["screenshot", ""],
            &["eval"],
            &["eval", " "],
            &["eval", "1", "--timeout-ms", "99"],
            &["eval", "1", "--timeout-ms", "30001"],
        ] {
            assert!(dev(bad).is_err(), "{bad:?}");
        }
        let old = Cli::try_parse_from(["disnans", "dom", "p"]).unwrap_err();
        assert_eq!(old.kind(), ErrorKind::InvalidSubcommand);
    }

    #[test]
    fn help_and_version_are_successful() {
        for flag in ["--help", "--version"] {
            let error = Cli::try_parse_from(["disnans", flag]).unwrap_err();
            assert_eq!(
                error.kind(),
                if flag == "--help" {
                    ErrorKind::DisplayHelp
                } else {
                    ErrorKind::DisplayVersion
                }
            );
        }
    }
}
