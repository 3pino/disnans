//! The move to `~/.3pino-works/disnans/`, and running beside older versions. Never uses platform-default directories.
//!
//! An older version is `LocalStore::open_at`: it reads and writes the old folders only, as released versions do.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, SystemTime},
};

use disnans_client_core::{
    DraftKey, DraftPlace, LocalStore, ServerUrl, StoreError, StoredValue, Surface,
};
use serde_json::{Value, json};

const SERVER: &str = "http://host:8100/disnans";
/// The draft file names released versions use for `SERVER` and the users `u1` / `u2`
const DRAFT_U1: &str = "f4cb260f11938c3088c11dc2d06728a379086f5b7efb96bf7ab06d1f34e74e61.json";
const DRAFT_U2: &str = "7244e5751d0f61a9578fdf8441c847b50e9339d64947fbe00f84a669688d68de.json";
const TAURI_ID: &str = "01J0000000000000000000TAUR";
const TUI_ID: &str = "01J00000000000000000000TUI";

fn key(user: &str) -> DraftKey {
    DraftKey {
        server: ServerUrl::parse(SERVER).unwrap(),
        user_id: user.to_owned(),
        place: DraftPlace::Main,
    }
}

fn value(text: &str) -> StoredValue<String> {
    StoredValue::Value(text.to_owned())
}

struct Env {
    temp: tempfile::TempDir,
}

impl Env {
    fn new() -> Self {
        Self {
            temp: tempfile::tempdir().unwrap(),
        }
    }

    fn path(&self, relative: &str) -> PathBuf {
        self.temp.path().join(relative)
    }

    fn unified(&self, relative: &str) -> PathBuf {
        self.path(".3pino-works/disnans").join(relative)
    }

    fn open(&self) -> LocalStore {
        LocalStore::open_in(
            self.path("config"),
            self.path("data"),
            self.path(".3pino-works/disnans"),
        )
        .unwrap()
    }

    /// An older version: the old folders only
    fn old(&self) -> LocalStore {
        LocalStore::open_at(self.temp.path()).unwrap()
    }

    fn write(&self, relative: &str, text: &str) {
        let path = self.path(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn text(&self, relative: &str) -> String {
        fs::read_to_string(self.path(relative)).unwrap()
    }

    fn json(&self, relative: &str) -> Value {
        serde_json::from_str(&self.text(relative)).unwrap()
    }

    /// The folders as released versions leave them
    fn previous_version(&self) {
        self.write(
            "config/config.json",
            r#"{"schema_version":1,"server_url":"http://host:8100/disnans"}"#,
        );
        self.write("config/config.lock", "");
        self.write(
            "config/devices.json",
            &format!(r#"{{"schema_version":1,"ids":{{"tauri":"{TAURI_ID}","tui":"{TUI_ID}"}}}}"#),
        );
        self.write("config/devices.lock", "");
        self.write(
            &format!("data/drafts/{DRAFT_U1}"),
            r#"{"schema_version":1,"body":"打ちかけ"}"#,
        );
        self.write(
            &format!("data/drafts/{DRAFT_U2}"),
            r#"{"schema_version":1,"body":null}"#,
        );
        self.write(
            &format!("data/drafts/{}", DRAFT_U1.replace(".json", ".lock")),
            "",
        );
    }

    /// Make everything written so far old, so that a later write is clearly the newer one
    fn age(&self) {
        let earlier = SystemTime::now() - Duration::from_secs(60);
        for path in files(self.temp.path()) {
            fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(earlier)
                .unwrap();
        }
    }

    /// Content and time of every file but the locks
    fn snapshot(&self) -> BTreeMap<PathBuf, (Vec<u8>, SystemTime)> {
        files(self.temp.path())
            .into_iter()
            .filter(|p| p.extension().is_none_or(|e| e != "lock"))
            .map(|p| {
                let modified = fs::metadata(&p).unwrap().modified().unwrap();
                let bytes = fs::read(&p).unwrap();
                (p, (bytes, modified))
            })
            .collect()
    }
}

fn files(dir: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            found.extend(files(&path));
        } else {
            found.push(path);
        }
    }
    found
}

#[test]
fn the_data_of_a_previous_version_moves_and_the_old_files_stay() {
    let env = Env::new();
    env.previous_version();
    let before = env.snapshot();

    let store = env.open();
    assert_eq!(store.notice(), None);
    assert_eq!(store.settings_path(), Some(env.unified("settings.jsonc")));
    assert_eq!(store.server_setting().unwrap(), value(SERVER));
    assert_eq!(
        store.load_draft_state(&key("u1")).unwrap(),
        value("打ちかけ")
    );
    assert_eq!(
        store.load_draft_state(&key("u2")).unwrap(),
        StoredValue::Cleared
    );
    assert_eq!(store.device_id(Surface::Tauri).unwrap(), TAURI_ID);
    assert_eq!(store.device_id(Surface::Tui).unwrap(), TUI_ID);
    assert!(
        !store.import_draft_if_missing(&key("u2"), "stale").unwrap(),
        "a cleared draft is not brought back"
    );
    assert!(!store.import_server_url_if_missing("localhost:1").unwrap());

    assert_eq!(
        env.json(".3pino-works/disnans/settings.jsonc"),
        json!({"schemaVersion": 1, "server_url": SERVER})
    );
    assert!(env.unified(&format!("drafts/{DRAFT_U1}")).is_file());
    assert!(env.unified(&format!("drafts/{DRAFT_U2}")).is_file());
    assert_eq!(
        env.json(".3pino-works/disnans/local/device.json")["ids"]["tauri"],
        TAURI_ID
    );
    assert_eq!(
        env.json(".3pino-works/disnans/local/migration-state.json")["migratedIds"],
        json!(["device", "settings", "state"])
    );
    let after = env.snapshot();
    for (path, (bytes, _)) in before {
        assert_eq!(after[&path].0, bytes, "{} is kept", path.display());
    }
}

#[test]
fn a_second_start_changes_nothing() {
    let env = Env::new();
    env.previous_version();
    let read = |store: &LocalStore| {
        (
            store.server_setting().unwrap(),
            store.load_draft_state(&key("u1")).unwrap(),
            store.device_id(Surface::Tauri).unwrap(),
        )
    };
    let first = read(&env.open());
    env.age();
    let before = env.snapshot();

    assert_eq!(read(&env.open()), first);
    assert_eq!(env.snapshot(), before);
}

#[test]
fn a_fresh_install_writes_the_new_folder_and_the_copy_that_others_read() {
    let env = Env::new();
    let store = env.open();
    assert_eq!(store.notice(), None);
    assert_eq!(store.server_setting().unwrap(), StoredValue::Missing);
    let tauri = store.device_id(Surface::Tauri).unwrap();
    assert_eq!(env.open().device_id(Surface::Tauri).unwrap(), tauri);

    store.set_server_url(Some("host:8100/disnans")).unwrap();
    store.save_draft(&key("u1"), Some("hello")).unwrap();

    assert_eq!(
        env.json(".3pino-works/disnans/settings.jsonc"),
        json!({"schemaVersion": 1, "server_url": SERVER})
    );
    // Byte for byte what released versions and Fixplor read
    assert_eq!(
        env.text("config/config.json"),
        r#"{"schema_version":1,"server_url":"http://host:8100/disnans"}"#
    );
    assert_eq!(env.old().device_id(Surface::Tauri).unwrap(), tauri);
    assert!(env.unified(&format!("drafts/{DRAFT_U1}")).is_file());
}

#[test]
fn a_value_imported_from_the_webview_is_written_to_both() {
    let env = Env::new();
    // A previous version has run here (it made the folders), but saved nothing in them
    env.old();
    let store = env.open();
    assert!(store.import_server_url_if_missing(SERVER).unwrap());
    assert!(store.import_draft_if_missing(&key("u1"), "legacy").unwrap());
    assert_eq!(store.server_setting().unwrap(), value(SERVER));
    assert_eq!(env.old().server_url().unwrap().as_deref(), Some(SERVER));
    assert_eq!(
        env.old().load_draft(&key("u1")).unwrap().as_deref(),
        Some("legacy")
    );
}

#[test]
fn a_move_that_fails_keeps_the_old_folders_and_is_tried_again() {
    let env = Env::new();
    env.previous_version();
    env.write("config/devices.json", "{broken");

    let store = env.open();
    assert!(store.notice().is_some());
    assert_eq!(store.settings_path(), None);
    assert_eq!(store.server_url().unwrap().as_deref(), Some(SERVER));
    assert!(store.device_id(Surface::Tauri).is_err(), "no new device");
    assert_eq!(env.text("config/devices.json"), "{broken");
    store.set_server_url(Some("changed:1")).unwrap();
    store.save_draft(&key("u1"), Some("while failed")).unwrap();
    assert!(!env.unified("settings.jsonc").exists());
    assert!(!env.unified("local/migration-state.json").exists());

    env.write(
        "config/devices.json",
        &format!(r#"{{"schema_version":1,"ids":{{"tauri":"{TAURI_ID}"}}}}"#),
    );
    let store = env.open();
    assert_eq!(store.notice(), None);
    assert_eq!(
        store.server_url().unwrap().as_deref(),
        Some("http://changed:1")
    );
    assert_eq!(
        store.load_draft(&key("u1")).unwrap().as_deref(),
        Some("while failed")
    );
    assert_eq!(store.device_id(Surface::Tauri).unwrap(), TAURI_ID);
}

#[test]
fn what_a_stopped_move_left_behind_is_replaced_by_the_current_data() {
    let env = Env::new();
    // Stopped after placing the files and before recording it
    env.write(
        ".3pino-works/disnans/settings.jsonc",
        r#"{"schemaVersion":1,"server_url":"http://stale:1"}"#,
    );
    env.write(
        &format!(".3pino-works/disnans/drafts/{DRAFT_U1}"),
        r#"{"schema_version":1,"body":"stale"}"#,
    );
    env.age();
    env.previous_version();

    let store = env.open();
    assert!(store.notice().is_some(), "the file that was there is kept");
    assert_eq!(store.server_url().unwrap().as_deref(), Some(SERVER));
    assert_eq!(
        store.load_draft(&key("u1")).unwrap().as_deref(),
        Some("打ちかけ")
    );
    assert!(files(&env.unified("")).iter().any(|p| {
        p.to_string_lossy()
            .contains("settings.jsonc.before-migration-")
    }));
}

#[test]
fn a_move_whose_files_cannot_be_placed_is_tried_again() {
    let env = Env::new();
    env.previous_version();
    // The second file cannot be placed
    fs::create_dir_all(env.unified("local/device.json")).unwrap();

    let store = env.open();
    assert!(store.notice().is_some());
    assert_eq!(store.settings_path(), None);
    assert!(!env.unified("local/migration-state.json").exists());
    // The old folders are in use, and what changes there is what moves the next time
    store.set_server_url(Some("later:1")).unwrap();
    env.age();
    store.save_draft(&key("u1"), Some("later")).unwrap();

    fs::remove_dir(env.unified("local/device.json")).unwrap();
    let store = env.open();
    assert_eq!(
        store.server_url().unwrap().as_deref(),
        Some("http://later:1")
    );
    assert_eq!(
        store.load_draft(&key("u1")).unwrap().as_deref(),
        Some("later")
    );
    assert_eq!(store.device_id(Surface::Tui).unwrap(), TUI_ID);
}

#[test]
fn broken_settings_are_not_overwritten() {
    let env = Env::new();
    env.previous_version();
    let store = env.open();
    store.server_url().unwrap();
    let broken = "{ \"server_url\": \"http://x\" ";
    fs::write(env.unified("settings.jsonc"), broken).unwrap();

    assert!(matches!(
        store.server_setting(),
        Err(StoreError::Settings { .. })
    ));
    assert!(store.settings_error().is_some());
    assert!(store.set_server_url(Some("other:1")).is_err());
    assert!(store.import_server_url_if_missing("other:1").is_err());
    assert_eq!(
        fs::read_to_string(env.unified("settings.jsonc")).unwrap(),
        broken
    );
    assert_eq!(store.last_known_server().as_deref(), Some(SERVER));
    assert_eq!(env.old().server_url().unwrap().as_deref(), Some(SERVER));
    // The rest keeps working
    assert_eq!(store.device_id(Surface::Tauri).unwrap(), TAURI_ID);
    store.save_draft(&key("u1"), Some("still")).unwrap();

    for unreadable in ["", r#"{"schemaVersion":2}"#, r#"{"server_url":5}"#] {
        fs::write(env.unified("settings.jsonc"), unreadable).unwrap();
        assert!(store.server_setting().is_err(), "{unreadable:?}");
        assert!(store.set_server_url(None).is_err(), "{unreadable:?}");
        assert_eq!(
            fs::read_to_string(env.unified("settings.jsonc")).unwrap(),
            unreadable
        );
    }
}

#[test]
fn broken_drafts_and_device_files_are_not_overwritten() {
    let env = Env::new();
    env.previous_version();
    env.write(&format!("data/drafts/{DRAFT_U1}"), "{broken");
    let store = env.open();
    assert_eq!(
        store.notice(),
        None,
        "one broken draft does not stop the move"
    );
    assert!(store.load_draft(&key("u1")).is_err());
    assert!(store.save_draft(&key("u1"), Some("replacement")).is_err());
    assert_eq!(env.text(&format!("data/drafts/{DRAFT_U1}")), "{broken");

    fs::write(env.unified("local/device.json"), "{broken").unwrap();
    assert!(store.device_id(Surface::Tauri).is_err());
    assert!(store.device_id(Surface::Cli).is_err());
    assert_eq!(
        fs::read_to_string(env.unified("local/device.json")).unwrap(),
        "{broken"
    );
}

#[test]
fn settings_edited_by_hand_apply_and_keep_their_comments() {
    let env = Env::new();
    env.previous_version();
    let store = env.open();
    store.server_url().unwrap();
    fs::write(
        env.unified("settings.jsonc"),
        "// mine\n{\n  \"schemaVersion\": 1,\n  \"server_url\": \"other:8100/disnans\", // home\n  \"extra\": 1,\n}\n",
    )
    .unwrap();

    assert_eq!(
        store.server_url().unwrap().as_deref(),
        Some("http://other:8100/disnans")
    );
    // Fixplor and older versions see it
    assert_eq!(
        env.old().server_url().unwrap().as_deref(),
        Some("http://other:8100/disnans")
    );

    store.set_server_url(Some("third:1")).unwrap();
    let text = fs::read_to_string(env.unified("settings.jsonc")).unwrap();
    assert!(text.starts_with("// mine\n"), "{text}");
    assert!(text.contains("\"http://third:1\", // home"), "{text}");
    assert!(text.contains("\"extra\": 1"), "{text}");

    // A removed line is a cleared address
    fs::write(env.unified("settings.jsonc"), "{}\n").unwrap();
    assert_eq!(store.server_setting().unwrap(), StoredValue::Cleared);
    assert_eq!(env.old().server_setting().unwrap(), StoredValue::Cleared);
}

#[test]
fn what_an_older_version_changes_is_taken_over_item_by_item() {
    let env = Env::new();
    env.previous_version();
    let store = env.open();
    store.set_server_url(Some("new:1")).unwrap();
    store
        .save_draft(&key("u1"), Some("from the new one"))
        .unwrap();
    store.save_draft(&key("u2"), Some("also new")).unwrap();
    let cli = store.device_id(Surface::Cli).unwrap();
    env.age();

    // Downgraded: the older version sees all of it, then changes one draft only
    let old = env.old();
    assert_eq!(old.server_url().unwrap().as_deref(), Some("http://new:1"));
    assert_eq!(
        old.device_id(Surface::Cli).unwrap(),
        cli,
        "no second device"
    );
    assert_eq!(
        old.load_draft(&key("u2")).unwrap().as_deref(),
        Some("also new")
    );
    old.save_draft(&key("u1"), Some("from the old one"))
        .unwrap();

    let store = env.open();
    assert_eq!(store.server_url().unwrap().as_deref(), Some("http://new:1"));
    assert_eq!(
        store.load_draft(&key("u1")).unwrap().as_deref(),
        Some("from the old one")
    );
    assert_eq!(
        store.load_draft(&key("u2")).unwrap().as_deref(),
        Some("also new")
    );

    // Then the server only
    env.age();
    env.old().set_server_url(Some("old:2")).unwrap();
    let store = env.open();
    assert_eq!(store.server_url().unwrap().as_deref(), Some("http://old:2"));
    assert_eq!(
        env.json(".3pino-works/disnans/settings.jsonc")["server_url"],
        "http://old:2"
    );
}

#[test]
fn a_draft_cleared_on_one_side_is_not_brought_back_by_the_other() {
    let env = Env::new();
    env.previous_version();
    let store = env.open();

    // Sent from the new version: the older one must not keep the text
    store.save_draft(&key("u1"), None).unwrap();
    assert_eq!(
        env.old().load_draft_state(&key("u1")).unwrap(),
        StoredValue::Cleared
    );

    // Sent from the older one: the new version must not keep it either
    store.save_draft(&key("u1"), Some("typing")).unwrap();
    env.age();
    env.old().save_draft(&key("u1"), None).unwrap();
    assert_eq!(
        store.load_draft_state(&key("u1")).unwrap(),
        StoredValue::Cleared
    );

    // Also when the unified folder is removed and the data moves again
    fs::remove_dir_all(env.unified("")).unwrap();
    let store = env.open();
    assert_eq!(
        store.load_draft_state(&key("u1")).unwrap(),
        StoredValue::Cleared
    );
    assert_eq!(store.device_id(Surface::Tauri).unwrap(), TAURI_ID);
}

#[test]
fn a_device_id_an_older_version_made_after_the_move_is_used() {
    let env = Env::new();
    let store = env.open();
    let tauri = store.device_id(Surface::Tauri).unwrap();
    let cli = env.old().device_id(Surface::Cli).unwrap();

    assert_eq!(
        store.existing_device_id(Surface::Cli).unwrap().as_deref(),
        Some(cli.as_str())
    );
    assert_eq!(store.device_id(Surface::Cli).unwrap(), cli);
    assert_eq!(store.device_id(Surface::Tauri).unwrap(), tauri);
}

#[test]
fn the_device_name_follows_the_side_that_changed() {
    let env = Env::new();
    let store = env.open();
    let name = |webview: Option<&str>| store.device_name(webview).unwrap();

    assert_eq!(name(None), None);
    // What the WebView of a previous version holds moves to the file
    assert_eq!(name(Some("PC")).as_deref(), Some("PC"));
    assert_eq!(
        env.json(".3pino-works/disnans/local/device.json")["name"],
        "PC"
    );
    store.set_device_name(Some(" 書斎 ")).unwrap();
    assert_eq!(name(Some("書斎")).as_deref(), Some("書斎"));
    // Renamed, then cleared, by an older version
    assert_eq!(name(Some("旧版")).as_deref(), Some("旧版"));
    assert_eq!(name(Some("")), None);
    // Changed in the file while the WebView did not change
    store.set_device_name(Some("ファイル")).unwrap();
    assert_eq!(name(Some("ファイル")).as_deref(), Some("ファイル"));
    // A WebView with nothing in it does not clear the name
    assert_eq!(name(None).as_deref(), Some("ファイル"));
    store.device_id(Surface::Tauri).unwrap();
    assert_eq!(name(None).as_deref(), Some("ファイル"));

    // With the old folders only, the WebView's name is the one
    assert_eq!(
        env.old().device_name(Some(" a ")).unwrap().as_deref(),
        Some("a")
    );
    assert_eq!(env.old().device_name(Some("")).unwrap(), None);
}

#[test]
fn the_window_state_is_taken_over_again_after_an_older_version_saved_it() {
    let env = Env::new();
    env.previous_version();
    env.write("app/.window-state.json", r#"{"main":{"width":800}}"#);
    let old = env.path("app/.window-state.json");
    let new = env.open().window_state_path(&old).unwrap().unwrap();
    assert_eq!(new, env.unified("local/window-state.json"));
    assert_eq!(
        fs::read_to_string(&new).unwrap(),
        r#"{"main":{"width":800}}"#
    );

    // The new version moves the window; the old file stays as it was
    fs::write(&new, r#"{"main":{"width":900}}"#).unwrap();
    env.open().window_state_path(&old).unwrap();
    assert_eq!(
        fs::read_to_string(&new).unwrap(),
        r#"{"main":{"width":900}}"#
    );

    env.write("app/.window-state.json", r#"{"main":{"width":700}}"#);
    env.open().window_state_path(&old).unwrap();
    assert_eq!(
        fs::read_to_string(&new).unwrap(),
        r#"{"main":{"width":700}}"#
    );

    assert_eq!(env.old().window_state_path(&old).unwrap(), None);
}

#[test]
fn android_keeps_the_unified_folder_under_files_dir() {
    let env = Env::new();
    env.previous_version();
    let store = LocalStore::open_android(env.temp.path()).unwrap();
    assert_eq!(store.notice(), None);
    assert_eq!(
        store.settings_path(),
        Some(env.path("files/3pino-works/disnans/settings.jsonc"))
    );
    assert_eq!(store.server_url().unwrap().as_deref(), Some(SERVER));
    assert_eq!(store.device_id(Surface::Tauri).unwrap(), TAURI_ID);
}

#[test]
fn processes_that_start_at_once_move_once_and_agree() {
    let env = Env::new();
    env.previous_version();
    env.write("config/devices.json", r#"{"schema_version":1,"ids":{}}"#);
    let children: Vec<_> = (0..4)
        .map(|_| {
            Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "unified_store_subprocess", "--nocapture"])
                .env("DISNANS_UNIFIED_TEST_ROOT", env.temp.path())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap()
        })
        .collect();
    std::thread::sleep(Duration::from_millis(200));
    env.write("go", "");
    let ids: Vec<String> = children
        .into_iter()
        .map(|child| {
            let output = child.wait_with_output().unwrap();
            assert!(
                output.status.success(),
                "{} {}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            String::from_utf8_lossy(&output.stdout)
                .lines()
                .find_map(|line| line.split_once("ids=").map(|(_, ids)| ids.to_owned()))
                .unwrap()
        })
        .collect();
    assert!(ids.windows(2).all(|w| w[0] == w[1]), "{ids:?}");
    assert_eq!(env.open().server_url().unwrap().as_deref(), Some(SERVER));
}

#[test]
fn unified_store_subprocess() {
    // Also discovered by the normal runner; only the spawned instances do anything.
    let Some(root) = std::env::var_os("DISNANS_UNIFIED_TEST_ROOT") else {
        return;
    };
    let root = PathBuf::from(root);
    while !root.join("go").exists() {
        std::thread::sleep(Duration::from_millis(2));
    }
    let store = LocalStore::open_in(
        root.join("config"),
        root.join("data"),
        root.join(".3pino-works/disnans"),
    )
    .unwrap();
    assert_eq!(store.notice(), None);
    assert_eq!(
        store.load_draft(&key("u1")).unwrap().as_deref(),
        Some("打ちかけ")
    );
    println!(
        "ids={} {}",
        store.device_id(Surface::Tauri).unwrap(),
        store.device_id(Surface::Cli).unwrap()
    );
}
