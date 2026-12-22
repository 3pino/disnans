use clap::{Args, Parser, Subcommand};
use disnans_client_core::dev_ipc::{
    DEFAULT_EVAL_TIMEOUT_MS, DEFAULT_LIMIT, DEFAULT_MAX_BYTES, DevRequest, DomMode,
    MAX_ALLOWED_BYTES, MAX_ALLOWED_DEPTH, MAX_ALLOWED_LIMIT, MAX_EVAL_TIMEOUT_MS,
    MIN_EVAL_TIMEOUT_MS,
};

/// disnans のコマンドラインクライアント。
#[derive(Debug, Parser)]
#[command(name = "disnans", version, about, arg_required_else_help = true)]
pub struct Cli {
    /// 接続先を一時的に上書きする（保存はしない）。
    #[arg(long, global = true, value_name = "URL")]
    pub server: Option<String>,

    /// DISNANS_DEV=1 のサーバーで使う開発用ユーザー（保存はしない）。
    #[arg(long, global = true, value_name = "LOGIN_NAME", value_parser = dev_user)]
    pub dev_user: Option<String>,

    #[command(subcommand)]
    pub command: Command,
}

#[derive(Debug, Subcommand)]
pub enum Command {
    /// 共通接続先ファイルの設定（GUI は後続ステップで移行）。
    Config {
        #[command(subcommand)]
        action: ConfigAction,
    },
    /// 自分のアカウント情報を表示する。
    Me(JsonOption),
    /// メインチャットの履歴を表示する（古い順）。
    Messages(MessagesArgs),
    /// 本文を検索する（新しい順。空白で区切った語をすべて含むもの）。
    Search(SearchArgs),
    /// メインチャットへ投稿する。自動再送はしない。
    Send(SendArgs),
    /// メッセージにリアクションを付ける。成否が不明でも自動再送しない。
    React(ReactArgs),
    /// 自分が付けたリアクションを外す。成否が不明でも自動再送しない。
    Unreact(ReactArgs),
    /// メインチャットの新着・編集・削除を1行ずつ表示し続ける。
    Watch(JsonOption),
    /// メインチャットを読み書きするターミナル画面（TUI）を開く。
    Tui,
    /// プラグイン・テーマを配布・一覧・削除する。
    #[command(subcommand)]
    Plugin(PluginAction),
    /// 共有フォルダのファイルを一覧・取得・送信・削除・移動・コピーする。
    #[command(subcommand)]
    Files(FilesAction),
    /// 新しいバージョンを確認し、あれば更新する（GitHub Releases）。
    Update(UpdateArgs),
    /// 起動中のデスクトップ版 Disnans を操作し、内容を読む（開発者向け）。
    ///
    /// 既定では無効です。アプリの「設定 → アプリ → 開発者 CLI」かトレイメニューでオンにしてください。開発用のデバッグビルドでは DISNANS_DEV_CLI=1 を指定して起動できます。
    /// オンの間は、このデバイスで動作するあなたのプログラムが、Disnans を自由に操作し、内容を読めます。
    #[command(subcommand)]
    Dev(DevAction),
}

#[derive(Debug, Subcommand)]
pub enum DevAction {
    /// Disnans の画面のスクリーンショットを PNG で保存する（他のアプリやデスクトップは写りません）。
    Screenshot(ScreenshotArgs),
    /// ウィンドウをスマートフォンの大きさ（390x844）にする。引数がなければ今の状態を表示する。
    ///
    /// Android の実機の再現ではありません。システムバーと安全領域の余白、戻るボタン、振動、APK の更新、Android の共有シート、
    /// Android の通話の仕組み、画面キーボード（IME）、複数の指のジェスチャーは再現しません。
    Mobile(MobileArgs),
    /// CSS セレクターに一致する要素を読む（既定は最初の要素の outerHTML）。
    Dom(DomArgs),
    /// WebView で JavaScript を実行する（Promise は完了を待ちます）。
    Eval(EvalArgs),
}

#[derive(Debug, Args)]
pub struct ScreenshotArgs {
    /// 保存先（CLI のカレントディレクトリ基準。省略すると disnans-日時.png）。既存のファイルは上書きします。
    #[arg(value_name = "path=FILENAME", value_parser = screenshot_path)]
    pub path: Option<std::path::PathBuf>,

    /// 結果を JSON で標準出力へ書く。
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
    /// on または off（省略すると今の状態を表示）。
    pub action: Option<Switch>,

    /// 結果を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
#[command(override_usage = "disnans dev dom selector=CSS [attr=NAME|css=PROP|total|text|inner] [all] [OPTIONS]")]
pub struct DomArgs {
    /// selector=CSS は必須。空白を含むときは引数を引用符で囲みます。
    ///
    /// attr=NAME は属性値、css=PROP は計算後の値（--accent などの変数も可）、
    /// total は一致数、text はテキスト、inner は innerHTML。既定は outerHTML。
    /// all は一致するすべての要素（--limit まで）。画面のメッセージ本文も出力に含まれます。
    #[arg(value_name = "DOM_ARGS", value_parser = dom_word, required = true, num_args = 1..)]
    words: Vec<DomWord>,

    /// 子孫をたどる深さの上限（0〜128。0 は一致した要素のみ）。
    #[arg(long, value_name = "N", value_parser = depth_arg)]
    pub max_depth: Option<usize>,

    /// 出力の上限（バイト。1〜2097152。既定 131072）。
    #[arg(long, value_name = "N", value_parser = max_bytes_arg)]
    pub max_bytes: Option<usize>,

    /// all で読む要素数の上限（1〜200。既定 20）。
    #[arg(long, value_name = "N", value_parser = limit_arg)]
    pub limit: Option<usize>,

    /// 結果を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct EvalArgs {
    /// 実行する JavaScript。式はその値が結果になり、複数の文は return で値を返します。`-` は標準入力から読みます。
    #[arg(value_name = "code=JAVASCRIPT", value_parser = code_arg)]
    pub code: String,

    /// 結果を待つ時間（ミリ秒。100〜30000）。
    #[arg(long, value_name = "N", default_value_t = DEFAULT_EVAL_TIMEOUT_MS,
          value_parser = clap::value_parser!(u64).range(MIN_EVAL_TIMEOUT_MS..=MAX_EVAL_TIMEOUT_MS))]
    pub timeout_ms: u64,

    /// 結果を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

fn screenshot_path(value: &str) -> Result<std::path::PathBuf, String> {
    match value.strip_prefix("path=") {
        Some(path) if !path.is_empty() => Ok(path.into()),
        _ => Err("保存先は path=FILENAME の形で指定してください".to_owned()),
    }
}

fn code_arg(value: &str) -> Result<String, String> {
    match value.strip_prefix("code=") {
        Some(code) if !code.trim().is_empty() => Ok(code.to_owned()),
        _ => Err("空でないコードを code=JAVASCRIPT の形で指定してください".to_owned()),
    }
}

#[derive(Debug, Clone)]
enum DomWord {
    Selector(String),
    Mode(DomMode),
    All,
}

fn dom_word(word: &str) -> Result<DomWord, String> {
    use DomWord::{All, Mode, Selector};
    match word {
        "all" => Ok(All),
        "inner" => Ok(Mode(DomMode::Inner)),
        "text" => Ok(Mode(DomMode::Text)),
        "total" => Ok(Mode(DomMode::Count)),
        _ => match word.split_once('=').filter(|(_, value)| !value.trim().is_empty()) {
            Some(("selector", value)) => Ok(Selector(value.to_owned())),
            Some(("attr", value)) => Ok(Mode(DomMode::Attr { name: value.to_owned() })),
            Some(("css", value)) => Ok(Mode(DomMode::Css { prop: value.to_owned() })),
            _ => Err("selector=CSS、attr=NAME、css=PROP、total、text、inner、all のいずれかを指定してください".to_owned()),
        },
    }
}

impl DomArgs {
    pub fn request(&self) -> Result<DevRequest, String> {
        let (mut selector, mut mode, mut all) = (None, None, false);
        for word in &self.words {
            match word {
                DomWord::Selector(value) if selector.is_none() => selector = Some(value.clone()),
                DomWord::Selector(_) => return Err("selector は 1 回のみ指定できます".to_owned()),
                DomWord::Mode(value) if mode.is_none() => mode = Some(value.clone()),
                DomWord::Mode(_) => return Err("attr、css、total、text、inner は同時に指定できません".to_owned()),
                DomWord::All if !all => all = true,
                DomWord::All => return Err("all は 1 回のみ指定できます".to_owned()),
            }
        }
        let selector = selector.ok_or_else(|| "selector=CSS を指定してください".to_owned())?;
        let mode = mode.unwrap_or(DomMode::Outer);
        if mode == DomMode::Count
            && (all || self.max_depth.is_some() || self.max_bytes.is_some() || self.limit.is_some())
        {
            return Err("total と all、--max-depth、--max-bytes、--limit は同時に指定できません".to_owned());
        }
        if self.max_depth.is_some() && !matches!(mode, DomMode::Outer | DomMode::Inner) {
            return Err("--max-depth は outerHTML と inner のみで使えます".to_owned());
        }
        Ok(DevRequest::Dom {
            selector,
            mode,
            all,
            max_depth: self.max_depth,
            max_bytes: self.max_bytes.unwrap_or(DEFAULT_MAX_BYTES),
            limit: self.limit.unwrap_or(DEFAULT_LIMIT),
        })
    }
}

fn bounded(value: &str, min: usize, max: usize) -> Result<usize, String> {
    value
        .parse()
        .ok()
        .filter(|n| (min..=max).contains(n))
        .ok_or_else(|| format!("{min}〜{max} の整数を指定してください"))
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
    /// フォルダの中身（ファイルならその項目）を表示する。
    Ls(FilesLsArgs),
    /// ファイルを取得する（`-` なら標準出力）。
    Get(FilesGetArgs),
    /// ローカルのファイルを送る（既存は `--force` で上書き）。
    Put(FilesPutArgs),
    /// 削除する（フォルダは `-r` が必要）。
    Rm(FilesRmArgs),
    /// 移動・名前の変更（TO は新しいパスそのもの）。
    Mv(FilesMoveArgs),
    /// コピー（TO は新しいパスそのもの。添付からのコピーも可）。
    Cp(FilesMoveArgs),
    /// フォルダを作る（親は必要）。
    Mkdir(FilesMkdirArgs),
}

#[derive(Debug, Args)]
pub struct FilesLsArgs {
    /// 共有フォルダからの相対パス。省略すると直下。
    pub path: Option<String>,
    /// 結果を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct FilesGetArgs {
    /// 取得するファイルのパス。
    pub path: String,
    /// 保存先（省略するとカレントに同じ名前で。フォルダならその中に。`-` は標準出力）。
    pub dest: Option<String>,
    /// 既存のローカルファイルを上書きする。
    #[arg(long)]
    pub force: bool,
}

#[derive(Debug, Args)]
pub struct FilesPutArgs {
    /// 送るローカルのファイル。
    pub local: std::path::PathBuf,
    /// 共有フォルダ内のパス（省略すると直下に同じ名前で。フォルダならその中に）。
    pub path: Option<String>,
    /// 既存のファイルを上書きする。
    #[arg(long)]
    pub force: bool,
    /// 結果を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct FilesRmArgs {
    pub path: String,
    /// フォルダを中身ごと消す。
    #[arg(short = 'r', long)]
    pub recursive: bool,
    /// 結果を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct FilesMoveArgs {
    pub from: String,
    pub to: String,
    /// 同名のファイルがあれば上書きする（フォルダへの上書きはサーバーが拒否）。
    #[arg(long)]
    pub force: bool,
    /// 結果を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct FilesMkdirArgs {
    pub path: String,
    /// 結果を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Subcommand)]
pub enum PluginAction {
    /// ディレクトリのプラグイン・テーマを配布（同じ id なら更新）する。
    Publish(PluginPublishArgs),
    /// 開発中（開発用フォルダ）と配布済みのプラグイン・テーマの一覧。
    List(PluginListArgs),
    /// プラグイン・テーマを削除する。
    Remove(PluginRemoveArgs),
    /// 開発用フォルダ（GUI の設定と同じ、このデバイスの `pluginsDevDir`）を表示・設定する。
    Devdir(PluginDevdirArgs),
}

#[derive(Debug, Args)]
pub struct PluginListArgs {
    /// 結果を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct PluginPublishArgs {
    /// 配布するプラグインの id（開発用フォルダ内の manifest.json の id で探す）。
    #[arg(required_unless_present = "dir", conflicts_with = "dir")]
    pub id: Option<String>,

    /// id の代わりに、manifest.json などがあるディレクトリを直接指定する。
    #[arg(long, value_name = "PATH")]
    pub dir: Option<std::path::PathBuf>,

    /// 自分だけのものとして配布する。
    #[arg(long, conflicts_with = "public")]
    pub private: bool,

    /// みんなに配布する。`--private` も指定しなければ、既存の公開状態を保つ（新規は public）。
    #[arg(long)]
    pub public: bool,

    /// manifest の id / version を表示するだけで、配布しない。
    #[arg(long)]
    pub dry_run: bool,

    /// 結果を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct PluginDevdirArgs {
    /// 設定するフォルダ（絶対パスに直して保存する。存在しなければ終了 2）。省略すると今の値を表示する。
    #[arg(value_name = "PATH", conflicts_with = "clear")]
    pub path: Option<std::path::PathBuf>,

    /// 未設定に戻す。
    #[arg(long)]
    pub clear: bool,

    /// 結果を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct PluginRemoveArgs {
    /// 削除するプラグイン・テーマの id。
    pub id: String,

    /// 結果を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct UpdateArgs {
    /// 確認だけして、インストールしない。
    #[arg(long)]
    pub check: bool,
}

#[derive(Debug, Args)]
pub struct ReactArgs {
    /// 対象のメッセージ ID。
    #[arg(value_name = "MESSAGE_ID")]
    pub message_id: String,

    /// 絵文字（例: 👍）。
    #[arg(value_name = "EMOJI", value_parser = emoji_arg)]
    pub emoji: String,

    /// 結果を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

/// 空・制御文字・長すぎるものは接続前に断る（細かい判定はサーバーが行う）。
fn emoji_arg(value: &str) -> Result<String, String> {
    if value.trim().is_empty() || value.len() > 64 || value.chars().any(char::is_control) {
        return Err("絵文字は 64 バイト以内で、空や制御文字を含めないでください".into());
    }
    Ok(value.to_owned())
}

#[derive(Debug, Args)]
pub struct SendArgs {
    /// 投稿する本文。引数はプロセス一覧やシェル履歴に残るため、機密や長文・複数行は `--stdin` を使う。
    #[arg(
        value_name = "TEXT",
        conflicts_with = "stdin",
        required_unless_present_any = ["stdin", "attach"]
    )]
    pub text: Option<String>,

    /// 添付するファイル（繰り返せる）。先にアップロードし、投稿に添付する（本文が空でもよい）。
    #[arg(long, value_name = "FILE")]
    pub attach: Vec<std::path::PathBuf>,

    /// 標準入力を EOF まで読んで本文にする。
    #[arg(long)]
    pub stdin: bool,

    /// 通知を送らずに投稿する。
    #[arg(long)]
    pub silent: bool,

    /// 返信先のメッセージ ID（メインチャットのメッセージ）。
    #[arg(long, value_name = "MESSAGE_ID")]
    pub reply_to: Option<String>,

    /// 確認済みの message_id と client_id を JSON で標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Subcommand)]
pub enum ConfigAction {
    /// 接続先を共通ファイルに保存する。
    SetServer { url: String },
    /// 保存済みの接続先を表示する。
    Show(JsonOption),
}

#[derive(Debug, Args)]
pub struct JsonOption {
    /// 機械処理向けに JSON を1値だけ標準出力へ書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct MessagesArgs {
    /// 読む件数（1〜200、既定50）。
    #[arg(long, default_value_t = 50, value_parser = clap::value_parser!(u32).range(1..=200))]
    pub limit: u32,

    /// 指定した ID より古いメッセージを読む。
    #[arg(long, value_name = "MESSAGE_ID", value_parser = nonempty)]
    pub before: Option<String>,

    /// 機械処理向けに Message の配列を JSON で書く。
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct SearchArgs {
    /// 探す語（空白で区切った語をすべて含むもの。大文字小文字は区別しない。200 文字まで）。
    #[arg(value_name = "QUERY", required = true, num_args = 1.., value_parser = nonempty_query)]
    pub query: Vec<String>,

    /// 読む件数（1〜200、既定50）。
    #[arg(long, default_value_t = 50, value_parser = clap::value_parser!(u32).range(1..=200))]
    pub limit: u32,

    /// 指定した ID より古い結果を探す（前回の最後の ID を渡して続きを読む）。
    #[arg(long, value_name = "MESSAGE_ID", value_parser = nonempty)]
    pub before: Option<String>,

    /// 機械処理向けに Message の配列を JSON で書く。
    #[arg(long)]
    pub json: bool,
}

impl SearchArgs {
    /// 語を空白 1 つでつないだ検索語。
    pub fn query_text(&self) -> String {
        self.query.join(" ")
    }
}

/// 検索語の上限（サーバーは 200 文字を超えると `query_too_long`）。
pub const SEARCH_QUERY_MAX: usize = 200;

fn nonempty_query(value: &str) -> Result<String, String> {
    if value.trim().is_empty() {
        Err("検索語は空にできません".to_owned())
    } else {
        Ok(value.to_owned())
    }
}

fn dev_user(value: &str) -> Result<String, String> {
    if value.trim().is_empty() || value.chars().any(char::is_control) {
        Err("開発用ユーザーには空文字や制御文字を使えません".to_owned())
    } else {
        Ok(value.to_owned())
    }
}

fn nonempty(value: &str) -> Result<String, String> {
    if value.trim().is_empty() {
        Err("メッセージ ID は空にできません".to_owned())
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
            dev(&["screenshot", "path=a = b.png", "--json"]),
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
        let Ok(DevAction::Dom(dom)) = dev(&["dom", "selector=a[href=\"x=y z\"]", "--json", "css=--accent"]) else {
            panic!("not dom");
        };
        assert!(matches!(dom.request(), Ok(DevRequest::Dom { selector, mode: DomMode::Css { prop }, .. })
            if selector == "a[href=\"x=y z\"]" && prop == "--accent"));
        for code in [&["eval", "--json", "code=1 === 1"][..], &["eval", "code=1 === 1", "--json"]] {
            assert!(matches!(
                dev(code),
                Ok(DevAction::Eval(e)) if e.code == "1 === 1" && e.json && e.timeout_ms == 5000
            ));
        }
        for code in ["-1", "-"] {
            assert!(matches!(dev(&["eval", &format!("code={code}")]), Ok(DevAction::Eval(e)) if e.code == code));
        }
    }

    #[test]
    fn dev_rejects_bad_values_and_exclusive_flags() {
        for bad in [
            &["dom"][..],
            &["dom", "selector= "],
            &["dom", "p"],
            &["dom", "selector=p", "all=true"],
            &["dom", "selector=p", "--all"],
            &["dom", "selector=p", "--max-depth", "129"],
            &["dom", "selector=p", "--max-bytes", "0"],
            &["dom", "selector=p", "--max-bytes", "2097153"],
            &["dom", "selector=p", "--limit", "201"],
            &["mobile", "toggle"],
            &["screenshot", "a.png"],
            &["screenshot", "path="],
            &["eval"],
            &["eval", "1"],
            &["eval", "code= "],
            &["eval", "code=1", "--timeout-ms", "99"],
            &["eval", "code=1", "--timeout-ms", "30001"],
        ] {
            assert!(dev(bad).is_err(), "{bad:?}");
        }
        for bad in [
            &["dom", "text"][..],
            &["dom", "selector=p", "selector=a"],
            &["dom", "selector=p", "all", "all"],
            &["dom", "selector=p", "attr=a", "inner"],
            &["dom", "selector=p", "attr=a", "css=b"],
            &["dom", "selector=p", "total", "text"],
            &["dom", "selector=p", "total", "all"],
            &["dom", "selector=p", "total", "--max-depth", "1"],
            &["dom", "selector=p", "total", "--max-bytes", "1"],
            &["dom", "selector=p", "total", "--limit", "1"],
            &["dom", "selector=p", "text", "--max-depth", "1"],
            &["dom", "selector=p", "attr=a", "--max-depth", "1"],
            &["dom", "selector=p", "css=a", "--max-depth", "1"],
        ] {
            let DevAction::Dom(args) = dev(bad).unwrap() else { panic!("not dom") };
            assert!(args.request().is_err(), "{bad:?}");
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
