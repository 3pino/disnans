//! What helps to make a plugin: `disnans plugin guide` and `new`, and what the running app says
//! about plugins.

use std::fs::{self, OpenOptions};
use std::io::Write as _;
use std::path::Path;
use std::time::Duration;

use clap::ValueEnum;
use disnans_client_core::dev_ipc::{
    DEFAULT_EVAL_TIMEOUT_MS, DISNANS_APP_ID, DevError, DevPayload, DevRequest, default_endpoint,
    request_at,
};
use serde::Deserialize;

/// The chapters are the documents of the repository, so that the CLI tells what its version does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum Chapter {
    Start,
    Basics,
    Commands,
    Views,
    Runtime,
    Call,
    Styles,
    Distribution,
    Ui,
}

const GUIDE: &str = include_str!("plugin_guide.txt");

pub fn guide(chapter: Option<Chapter>) -> &'static str {
    match chapter {
        None => GUIDE,
        Some(Chapter::Start) => include_str!("../../../docs/plugins/README.md"),
        Some(Chapter::Basics) => include_str!("../../../docs/plugins/basics.md"),
        Some(Chapter::Commands) => include_str!("../../../docs/plugins/commands.md"),
        Some(Chapter::Views) => include_str!("../../../docs/plugins/views.md"),
        Some(Chapter::Runtime) => include_str!("../../../docs/plugins/runtime.md"),
        Some(Chapter::Call) => include_str!("../../../docs/plugins/call.md"),
        Some(Chapter::Styles) => include_str!("../../../docs/plugins/styles.md"),
        Some(Chapter::Distribution) => include_str!("../../../docs/plugins/distribution.md"),
        Some(Chapter::Ui) => include_str!("../../../docs/plugins/ui.md"),
    }
}

/// Set by Pinohub's `3pino-works disnans` for the command it runs. Without it (an older Pinohub, or none) the
/// guide names the commands of `disnans`, which can always be run.
pub fn through_pinohub() -> bool {
    std::env::var_os("THREEPINO_WORKS_CLI").is_some()
}

/// What `plugin guide` prints; `pinohub` is for `3pino-works disnans plugin guide`.
pub fn guide_text(chapter: Option<Chapter>, pinohub: bool) -> String {
    let text = guide(chapter).trim_end();
    if !pinohub {
        return text.to_owned();
    }
    match chapter {
        None => text
            .replace("disnans plugin ", "3pino-works disnans plugin ")
            .replace("disnans dev ", "3pino-works disnans dev "),
        // The chapters are the documents, which are also read without Pinohub
        Some(_) => format!("Run the `disnans` of this text as `3pino-works disnans`.\n\n{text}"),
    }
}

/// `(file name, content)`; `{id}` and `{api}` are replaced.
const TEMPLATE: [(&str, &str); 5] = [
    ("manifest.json", include_str!("template/manifest.json")),
    ("main.js", include_str!("template/main.js")),
    // Under this name in the repository, whose .gitignore leaves out every AGENTS.md
    ("AGENTS.md", include_str!("template/agent-notes.md")),
    ("tsconfig.json", include_str!("template/tsconfig.json")),
    (
        "disnans.d.ts",
        include_str!("../../../packages/plugin-sdk/index.d.ts"),
    ),
];

/// The app's host API version, read from its source
fn api_version() -> &'static str {
    include_str!("../../../app/src/lib/plugins/types.ts")
        .split_once("export const API_VERSION = ")
        .and_then(|(_, rest)| rest.split_once(';'))
        .map_or("1", |(version, _)| version)
}

/// An id of a manifest (app/src/lib/plugins/manifest.ts) which can also name a slash command,
/// as the one of the template does.
pub fn check_id(id: &str) -> Result<(), String> {
    let ok = (2..=32).contains(&id.len())
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if ok {
        Ok(())
    } else {
        Err("an id is 2 to 32 of a-z, 0-9 and -, and does not start with -".to_owned())
    }
}

/// The template's AGENTS.md, which an AI reads in the folder. The folder may be read where `3pino-works` does not
/// run `disnans`, so the command of `disnans` is named too.
fn agent_notes(text: &str, pinohub: bool) -> String {
    if !pinohub {
        return text.to_owned();
    }
    text.replace(
        "`disnans plugin guide`",
        "`3pino-works disnans plugin guide` (or `disnans plugin guide`)",
    )
}

/// Writes the template into `dir`, which must be empty or not exist.
pub fn create(id: &str, dir: &Path) -> Result<(), String> {
    check_id(id)?;
    let failed = |e: std::io::Error| format!("cannot write {}: {e}", dir.display());
    fs::create_dir_all(dir).map_err(failed)?;
    if fs::read_dir(dir).map_err(failed)?.next().is_some() {
        return Err(format!("not empty: {}", dir.display()));
    }
    for (name, content) in TEMPLATE {
        let content = match name {
            "disnans.d.ts" => content.to_owned(),
            "AGENTS.md" => agent_notes(&content.replace("{id}", id), through_pinohub()),
            _ => content.replace("{id}", id).replace("{api}", api_version()),
        };
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(dir.join(name))
            .and_then(|mut file| file.write_all(content.as_bytes()))
            .map_err(failed)?;
    }
    Ok(())
}

/// A function of app/src/lib/plugins/host.svelte.ts
const STATE_CODE: &str = "return window.__DISNANS_DEV_PLUGINS__?.() ?? null";

#[derive(Debug, Deserialize)]
pub struct PluginState {
    pub id: String,
    pub enabled: bool,
    pub loaded: bool,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct AppState {
    plugins: Vec<PluginState>,
}

/// The plugins of the running app, after it has read the settings and the dev folder again.
pub async fn app_state() -> Result<Vec<PluginState>, String> {
    let failed = |e: DevError| match e.code() {
        "app_not_running" => "Disnans is not running".to_owned(),
        _ => e.to_string(),
    };
    let endpoint = default_endpoint(DISNANS_APP_ID).map_err(failed)?;
    let request = DevRequest::Eval {
        code: STATE_CODE.to_owned(),
        timeout_ms: DEFAULT_EVAL_TIMEOUT_MS,
    };
    // The app's own timeout comes first, so that its answer arrives
    let timeout = Duration::from_millis(DEFAULT_EVAL_TIMEOUT_MS) + Duration::from_secs(3);
    let payload = request_at(&endpoint, &request, timeout)
        .await
        .map_err(failed)?;
    let DevPayload::Eval(result) = payload else {
        return Err("unexpected answer".to_owned());
    };
    serde_json::from_value::<AppState>(result.value)
        .map(|state| state.plugins)
        .map_err(|_| "the app did not tell about its plugins".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_template_is_a_plugin_which_can_be_published() {
        let base = tempfile::tempdir().unwrap();
        let dir = base.path().join("hello");
        create("hello", &dir).unwrap();

        let manifest = fs::read(dir.join("manifest.json")).unwrap();
        let info = disnans_client_core::dev_plugins::parse_manifest(&manifest).unwrap();
        assert_eq!((info.id.as_str(), info.kind.as_str()), ("hello", "plugin"));
        let value: serde_json::Value = serde_json::from_slice(&manifest).unwrap();
        assert!(value["minApiVersion"].as_u64().unwrap() > 1);
        let main = fs::read_to_string(dir.join("main.js")).unwrap();
        assert!(main.contains("slash: 'hello'") && !main.contains("{id}"));
        assert!(dir.join("disnans.d.ts").is_file());

        // Nothing of an existing folder is overwritten
        assert!(create("hello", &dir).unwrap_err().starts_with("not empty"));
        for id in ["a", "-ab", "Dice", "a_b", "../x"] {
            assert!(create(id, &base.path().join("other")).is_err(), "{id}");
        }
    }

    /// Through Pinohub the commands of the guide are `3pino-works disnans …`; else those of `disnans`, which an
    /// older Pinohub, or none, can run.
    #[test]
    fn the_guide_names_the_commands_as_it_was_reached() {
        assert_eq!(guide_text(None, false), GUIDE.trim_end());
        let pinohub = guide_text(None, true);
        let all = pinohub.matches("disnans plugin ").count() + pinohub.matches("disnans dev ").count();
        let named = pinohub.matches("3pino-works disnans ").count();
        assert!(all > 0 && all == named, "{pinohub}");
        assert!(pinohub.contains("3pino-works disnans plugin new <id>"), "{pinohub}");
        assert!(guide_text(Some(Chapter::Start), true).starts_with("Run the `disnans`"));

        let notes = TEMPLATE[2].1;
        assert_eq!(agent_notes(notes, false), notes);
        assert!(agent_notes(notes, true).contains("`3pino-works disnans plugin guide` (or"));
    }

    /// A new document of the plugins has to become a chapter.
    #[test]
    fn every_document_is_a_chapter() {
        let docs = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/plugins");
        let mut count = 0;
        for entry in fs::read_dir(docs).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_some_and(|e| e == "md") {
                let content = fs::read_to_string(&path).unwrap();
                assert!(
                    Chapter::value_variants()
                        .iter()
                        .any(|chapter| guide(Some(*chapter)) == content),
                    "{}",
                    path.display()
                );
                count += 1;
            }
        }
        assert_eq!(count, Chapter::value_variants().len());
        // An agent takes the version from the documents as well as from the template
        let current = format!("いまの版は `{}`", api_version());
        assert!(guide(Some(Chapter::Basics)).contains(&current), "{current}");
        for chapter in Chapter::value_variants() {
            let name = chapter.to_possible_value().unwrap().get_name().to_owned();
            assert!(guide(None).contains(&name), "{name}");
        }
    }
}
