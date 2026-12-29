//! Disnans's part of the shared diagnostic log (`tauri-plugin-diag`, which holds the screen's
//! commands, the files in `~/.3pino-works/disnans/app/logs/` and the upload). Reports can be sent to the
//! server, so nothing recorded here may carry message text, drafts, attachment names or contents,
//! search words, other people's names, tokens or what is said in a call.

use std::any::Any;
use std::panic::Location;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_diag::{diag_log, DiagConfig, DiagExt, DiagHookContext};

use crate::chat_bridge::ChatHub;

pub fn config() -> DiagConfig<Wry> {
    DiagConfig::new("disnans", "Disnans", env!("CARGO_PKG_VERSION"))
        // Disnans records panics itself, without their message (`install_panic_hook`)
        .install_panic_hook(false)
        .android_notification_channels(
            ["messages", "connection", "call", "screen_capture"]
                .map(String::from)
                .to_vec(),
        )
        .server_url(server_url)
        .clear_extra(|ctx| {
            remove_old_files(ctx.logs_dir, ctx.app.path().app_cache_dir().ok().as_deref());
        })
}

/// Removes at start what earlier versions left, which can hold message text. In the background, so
/// that a slow disk does not hold the app up; what cannot be removed is left for 削除.
pub fn remove_old_logs_at_start(app: &AppHandle) {
    let logs_dir = app.diag().logs_dir().map(Path::to_path_buf);
    let cache_dir = app.path().app_cache_dir().ok();
    std::thread::spawn(move || remove_old_files(logs_dir.as_deref(), cache_dir.as_deref()));
}

/// Where reports go: pinohub's server, else the server of the chat connection.
fn server_url(ctx: &DiagHookContext<'_, Wry>) -> Option<String> {
    tauri_plugin_pinohub::get_server(ctx.app)
        .ok()
        .map(|server| server.url)
        .filter(|url| !url.is_empty())
        .or_else(|| {
            ctx.app
                .try_state::<ChatHub>()
                .and_then(|hub| hub.server_url())
        })
        .map(|url| server_root(&url))
}

/// The server's address without Disnans's own path: reports go to `<root>/pinohub/api/reports`.
fn server_root(url: &str) -> String {
    let url = url.trim_end_matches('/');
    url.strip_suffix("/disnans").unwrap_or(url).to_owned()
}

/// Earlier versions kept their log in `logs/diag/`, where it can hold message text (plugin output,
/// server errors), and copied it into the cache for the Android share sheet. Reports never read
/// either.
fn remove_old_files(logs_dir: Option<&Path>, cache_dir: Option<&Path>) {
    if let Some(cache_dir) = cache_dir {
        let _ = std::fs::remove_dir_all(cache_dir.join("diag-export"));
    }
    let Some(logs_dir) = logs_dir else { return };
    let _ = std::fs::remove_dir_all(logs_dir.join("diag"));
    let _ = std::fs::remove_dir_all(logs_dir.join("diag.moving"));
    // Android before v0.2.98-beta.7 used `filesDir/diag`; the logs folder is
    // `filesDir/3pino-works/disnans/logs`
    #[cfg(target_os = "android")]
    if let Some(files_dir) = logs_dir.ancestors().nth(3) {
        let _ = std::fs::remove_dir_all(files_dir.join("diag"));
    }
}

/// Records panics in `crash.log` without their message, which can quote message text (slicing
/// inside a character prints the string, for example).
pub fn install_panic_hook(logs_dir: PathBuf) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let entry = panic_entry(info.payload(), info.location());
        let _ = diag_log::record_crash(&logs_dir, &entry);
        previous(info);
    }));
}

fn panic_entry(payload: &dyn Any, location: Option<&Location<'_>>) -> String {
    let location = location.map_or_else(
        || "<unknown>".to_owned(),
        |l| format!("{}:{}:{}", l.file(), l.line(), l.column()),
    );
    // Only a message written in the code is kept: a formatted one can hold data
    let message = payload
        .downcast_ref::<&str>()
        .copied()
        .unwrap_or("(omitted)");
    format!(
        "app: disnans {}\nthread: {}\nlocation: {location}\nmessage: {message}\n",
        env!("CARGO_PKG_VERSION"),
        std::thread::current().name().unwrap_or("<unnamed>"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_root_drops_the_app_path() {
        assert_eq!(server_root("http://host:8100/disnans"), "http://host:8100");
        assert_eq!(server_root("http://host:8100/disnans/"), "http://host:8100");
        assert_eq!(server_root("http://host:8100"), "http://host:8100");
        assert_eq!(server_root("http://host/x/disnans"), "http://host/x");
    }

    #[test]
    fn panic_entry_leaves_out_formatted_messages() {
        let location = Location::caller();
        let formatted: String = format!("inside 'あ' of `{}`", "secret message");
        let entry = panic_entry(&formatted, Some(location));
        assert!(!entry.contains("secret message"));
        assert!(entry.contains("message: (omitted)"));
        assert!(entry.contains(&format!("location: {}:", location.file())));

        let written = panic_entry(&"index out of range", None);
        assert!(written.contains("message: index out of range"));
        assert!(written.contains("location: <unknown>"));
    }

    #[test]
    fn only_what_earlier_versions_left_is_removed() {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("logs");
        let cache = dir.path().join("cache");
        let old = logs.join("diag");
        let copies = cache.join("diag-export");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::create_dir_all(&copies).unwrap();
        std::fs::write(old.join("diag.log"), "old").unwrap();
        std::fs::write(logs.join("app.log"), "new").unwrap();

        remove_old_files(Some(&logs), Some(&cache));

        assert!(!old.exists() && !copies.exists());
        assert!(logs.join("app.log").exists());
        // Nothing left to remove, and unknown folders: no failure
        remove_old_files(Some(&logs), None);
        remove_old_files(None, Some(&dir.path().join("missing")));
    }
}
