//! Disnans's part of the shared diagnostic log (`tauri-plugin-diag`, which holds the screen's
//! commands, the files in `~/.3pino-works/disnans/logs/` and the upload). Reports can be sent to the
//! server, so nothing recorded here may carry message text, drafts, attachment names or contents,
//! search words, other people's names, tokens or what is said in a call.

use std::any::Any;
use std::panic::Location;
use std::path::{Path, PathBuf};

use tauri::{Manager, Wry};
use tauri_plugin_diag::{diag_log, DiagConfig, DiagHookContext};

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
            if let Some(dir) = ctx.logs_dir {
                remove_old_logs(dir);
            }
            // The copies earlier versions made for the share sheet
            #[cfg(target_os = "android")]
            if let Ok(cache) = ctx.app.path().app_cache_dir() {
                let _ = std::fs::remove_dir_all(cache.join("diag-export"));
            }
        })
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
/// server errors). Reports never read it; clearing the log removes it.
fn remove_old_logs(logs_dir: &Path) {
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
    fn clearing_removes_the_logs_of_earlier_versions() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("diag");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("diag.log"), "old").unwrap();
        std::fs::write(dir.path().join("app.log"), "new").unwrap();

        remove_old_logs(dir.path());

        assert!(!old.exists());
        assert!(dir.path().join("app.log").exists());
    }
}
