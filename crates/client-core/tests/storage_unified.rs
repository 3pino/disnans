//! The move to `~/.3pino-works/disnans/`, what older versions leave and change in the old folders, and their
//! removal. Never uses platform-default directories.
//!
//! An older version is `LocalStore::open_at`: it reads and writes the old folders only, as released versions do.

use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, SystemTime},
};

use app_paths::old::{Refused, Removed};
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
        self.try_open().unwrap()
    }

    fn try_open(&self) -> Result<LocalStore, StoreError> {
        LocalStore::open_in(
            self.path("config"),
            self.path("data"),
            self.path(".3pino-works/disnans"),
        )
    }

    fn old(&self) -> LocalStore {
        LocalStore::open_at(self.temp.path()).unwrap()
    }

    /// An older version saves a server address: its `config.json`, byte for byte
    fn old_saves_server(&self, url: &str) {
        self.write("config/config.json", &old_config(url));
    }

    fn edit_settings_server(&self, url: &str) {
        self.write(
            ".3pino-works/disnans/settings.jsonc",
            &format!(r#"{{"schemaVersion":1,"server_url":"{url}"}}"#),
        );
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

    fn previous_version(&self) {
        self.previous_version_in("config", "data");
    }

    fn previous_version_in(&self, config: &str, data: &str) {
        self.write(
            &format!("{config}/config.json"),
            r#"{"schema_version":1,"server_url":"http://host:8100/disnans"}"#,
        );
        self.write(&format!("{config}/config.lock"), "");
        self.write(
            &format!("{config}/devices.json"),
            &format!(r#"{{"schema_version":1,"ids":{{"tauri":"{TAURI_ID}","tui":"{TUI_ID}"}}}}"#),
        );
        self.write(&format!("{config}/devices.lock"), "");
        self.write(
            &format!("{data}/drafts/{DRAFT_U1}"),
            r#"{"schema_version":1,"body":"打ちかけ"}"#,
        );
        self.write(
            &format!("{data}/drafts/{DRAFT_U2}"),
            r#"{"schema_version":1,"body":null}"#,
        );
        self.write(
            &format!("{data}/drafts/{}", DRAFT_U1.replace(".json", ".lock")),
            "",
        );
    }

    /// Run `case` of `default_locations_subprocess` with every default location in this folder, for
    /// `LocalStore::open_default`: the old folders are `appdata/disnans` and `localappdata/disnans`, the new one
    /// `works/disnans`. `overrides` are variables naming folders in this one.
    fn run_with_defaults(&self, case: &str, overrides: &[(&str, &str)]) {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args(["--exact", "default_locations_subprocess", "--nocapture"])
            .env("DISNANS_DEFAULTS_TEST_ROOT", self.temp.path())
            .env("DISNANS_DEFAULTS_TEST_CASE", case)
            .env("HOME", self.path("home"))
            .env("USERPROFILE", self.path("home"))
            .env("XDG_CONFIG_HOME", self.path("appdata"))
            .env("APPDATA", self.path("appdata"))
            .env("XDG_DATA_HOME", self.path("localappdata"))
            .env("LOCALAPPDATA", self.path("localappdata"))
            .env("THREEPINO_WORKS_HOME", self.path("works"))
            .env_remove("DISNANS_CLIENT_CONFIG_DIR")
            .env_remove("DISNANS_CLIENT_DATA_DIR");
        for (name, folder) in overrides {
            command.env(name, self.path(folder));
        }
        let output = command.output().unwrap();
        assert!(
            output.status.success(),
            "{} {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(self.path("ran").is_file(), "the case ran");
        fs::remove_file(self.path("ran")).unwrap();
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

    /// A start of the app which removes what the versions before left; the home folder is this one
    fn remove(&self, store: &LocalStore) -> Result<Removed, Refused> {
        self.remove_with(store, &|_| None)
    }

    fn remove_with(
        &self,
        store: &LocalStore,
        env: &dyn Fn(&str) -> Option<OsString>,
    ) -> Result<Removed, Refused> {
        let window = self.path("app/.window-state.json");
        store.remove_old(self.temp.path(), Some(&window), env)
    }

    /// A previous version's data, moved by an earlier start; the store of the next one
    fn moved() -> (Self, LocalStore) {
        let env = Self::new();
        env.previous_version();
        env.open();
        let store = env.open();
        (env, store)
    }

    /// What else the versions before leave in the old places
    fn leave_other_files(&self) {
        // Left by writes which were stopped
        self.write("config/.tmpAb12Cd", "x");
        self.write("data/drafts/.tmpEf34Gh", "x");
        self.write("app/.window-state.json", "{}");
        // On Windows the data folder is the one the program is installed in
        self.write("data/disnans.exe", "program");
    }

    /// The files in the old places
    fn old_files(&self) -> Vec<String> {
        let mut found: Vec<String> = ["config", "data", "app"]
            .iter()
            .map(|folder| self.path(folder))
            .filter(|folder| folder.is_dir())
            .flat_map(|folder| files(&folder))
            .map(|path| {
                let below = path.strip_prefix(self.temp.path()).unwrap();
                let parts: Vec<_> = below
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy())
                    .collect();
                parts.join("/")
            })
            .collect();
        found.sort();
        found
    }

    fn retired(&self) -> bool {
        let app = app_paths::AppPaths::from_root(self.path(".3pino-works/disnans")).unwrap();
        app_paths::old::retired(&app)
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

fn old_config(url: &str) -> String {
    format!(r#"{{"schema_version":1,"server_url":"{url}"}}"#)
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

/// A link to a folder: a symlink, on Windows a junction (which needs no privilege)
fn link_dir(target: &Path, link: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    {
        // `mklink` takes a `/` as the start of an option
        let native = |path: &Path| path.components().collect::<PathBuf>();
        let status = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(native(link))
            .arg(native(target))
            .stdout(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
    }
}

/// Until this is dropped, the file can be read but not replaced
#[cfg(unix)]
struct Unwritable(PathBuf);

#[cfg(unix)]
impl Unwritable {
    fn new(file: &Path) -> Self {
        use std::os::unix::fs::PermissionsExt;
        let dir = file.parent().unwrap().to_path_buf();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o500)).unwrap();
        Self(dir)
    }
}

#[cfg(unix)]
impl Drop for Unwritable {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(0o700));
    }
}

#[cfg(windows)]
struct Unwritable {
    _open: fs::File,
}

#[cfg(windows)]
impl Unwritable {
    fn new(file: &Path) -> Self {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 1;
        let open = fs::File::options()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(file)
            .unwrap();
        Self { _open: open }
    }
}

#[test]
fn the_data_of_a_previous_version_moves_and_the_old_files_stay() {
    let env = Env::new();
    env.previous_version();
    let before = env.snapshot();

    let store = env.open();
    assert_eq!(store.notice(), None);
    assert_eq!(store.logs_dir(), Some(env.unified("logs")));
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

/// A later version moves what the app manages into `app/`: after going back to this version, it is read there
#[test]
fn the_folders_are_followed_into_app() {
    let env = Env::new();
    env.previous_version();
    env.open().save_draft(&key("u1"), Some("続き")).unwrap();
    fs::create_dir(env.unified("app")).unwrap();
    fs::rename(env.unified("local"), env.unified("app/local")).unwrap();

    let store = env.open();
    assert_eq!(store.notice(), None);
    assert_eq!(store.logs_dir(), Some(env.unified("app").join("logs")));
    assert_eq!(store.server_setting().unwrap(), value(SERVER));
    assert_eq!(store.device_id(Surface::Tauri).unwrap(), TAURI_ID);
    // The drafts stay at the top
    assert_eq!(
        store.load_draft(&key("u1")).unwrap().as_deref(),
        Some("続き")
    );
    assert!(env.unified(&format!("drafts/{DRAFT_U1}")).is_file());
    assert!(
        !env.unified("local").exists(),
        "nothing is made again at the top"
    );
}

/// What a start does first (`LocalStore::move_default_folder_into_app`)
#[test]
fn the_moved_folder_is_read_in_app_and_the_drafts_stay() {
    let env = Env::new();
    env.previous_version();
    env.open().save_draft(&key("u1"), Some("続き")).unwrap();

    let app = app_paths::AppPaths::from_root(env.path(".3pino-works/disnans")).unwrap();
    let done = app_paths::layout::move_into_app(&app, &[], || Ok(())).unwrap();
    assert!(done.left.is_empty(), "{:?}", done.left);
    assert!(env.unified("app/local/migration-state.json").is_file());

    let store = env.open();
    assert_eq!(store.notice(), None);
    assert_eq!(store.server_setting().unwrap(), value(SERVER));
    assert_eq!(store.device_id(Surface::Tauri).unwrap(), TAURI_ID);
    assert_eq!(
        store.load_draft(&key("u1")).unwrap().as_deref(),
        Some("続き")
    );
    assert!(env.unified(&format!("drafts/{DRAFT_U1}")).is_file());
    assert!(!env.unified("local").exists());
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
fn a_fresh_install_makes_no_old_folder() {
    let env = Env::new();
    let store = env.open();
    assert_eq!(store.notice(), None);
    assert_eq!(store.server_setting().unwrap(), StoredValue::Missing);
    let tauri = store.device_id(Surface::Tauri).unwrap();
    assert_eq!(env.open().device_id(Surface::Tauri).unwrap(), tauri);

    store.save_draft(&key("u1"), Some("hello")).unwrap();
    assert!(store.import_draft_if_missing(&key("u2"), "legacy").unwrap());

    assert!(env.unified(&format!("drafts/{DRAFT_U1}")).is_file());
    assert!(!env.path("config").exists() && !env.path("data").exists());
}

#[test]
fn what_is_saved_now_is_not_written_to_the_old_folders() {
    let env = Env::new();
    env.previous_version();
    let store = env.open();
    let before = env.old_files();
    let bytes = |path: &str| env.text(path);
    let old: Vec<String> = before
        .iter()
        .filter(|p| !p.ends_with(".lock"))
        .map(|p| bytes(p))
        .collect();

    env.edit_settings_server("http://new:1");
    store.server_url().unwrap();
    store.save_draft(&key("u1"), Some("new text")).unwrap();
    store.load_draft(&key("u1")).unwrap();
    store.device_id(Surface::Cli).unwrap();

    assert_eq!(env.old_files(), before);
    let after: Vec<String> = before
        .iter()
        .filter(|p| !p.ends_with(".lock"))
        .map(|p| bytes(p))
        .collect();
    assert_eq!(after, old);
}

#[test]
fn a_move_that_fails_keeps_the_old_folders_and_is_tried_again() {
    let env = Env::new();
    env.previous_version();
    env.write("config/devices.json", "{broken");

    let store = env.open();
    assert!(store.notice().is_some());
    assert_eq!(store.logs_dir(), None);
    assert_eq!(store.server_url().unwrap().as_deref(), Some(SERVER));
    assert!(store.device_id(Surface::Tauri).is_err(), "no new device");
    assert_eq!(env.text("config/devices.json"), "{broken");
    env.old_saves_server("http://changed:1");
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
    assert_eq!(store.logs_dir(), None);
    assert!(!env.unified("local/migration-state.json").exists());
    // The old folders are in use, and what changes there is what moves the next time
    env.old_saves_server("http://later:1");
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

/// The old folder is a link to a disk that is not connected: not "no old data", which would make a second device
fn an_old_folder_behind_a_broken_link(folder: &str) {
    let env = Env::new();
    env.previous_version();
    fs::create_dir(env.path("disk")).unwrap();
    fs::rename(env.path(folder), env.path("disk/folder")).unwrap();
    link_dir(&env.path("disk/folder"), &env.path(folder));
    fs::rename(env.path("disk"), env.path("unplugged")).unwrap();

    assert!(
        env.try_open().is_err(),
        "an error, as older versions report"
    );
    assert!(!env.unified("local/migration-state.json").exists());

    // Connected again: the data moves and the device stays the same
    fs::rename(env.path("unplugged"), env.path("disk")).unwrap();
    let store = env.open();
    assert_eq!(store.notice(), None);
    assert_eq!(store.server_url().unwrap().as_deref(), Some(SERVER));
    assert_eq!(store.device_id(Surface::Tauri).unwrap(), TAURI_ID);
    assert_eq!(
        store.load_draft(&key("u1")).unwrap().as_deref(),
        Some("打ちかけ")
    );
}

#[test]
fn an_old_config_folder_that_is_a_broken_link_is_not_taken_as_empty() {
    an_old_folder_behind_a_broken_link("config");
}

#[test]
fn an_old_data_folder_that_is_a_broken_link_is_not_taken_as_empty() {
    an_old_folder_behind_a_broken_link("data");
}

#[test]
fn an_old_drafts_folder_that_is_a_broken_link_is_not_taken_as_empty() {
    an_old_folder_behind_a_broken_link("data/drafts");
}

/// What is read and written stays in one place until the next start
#[test]
fn a_move_that_fails_is_tried_once_a_run() {
    let env = Env::new();
    env.previous_version_in("appdata/disnans", "localappdata/disnans");
    env.write("appdata/disnans/devices.json", "{broken");
    env.run_with_defaults("once", &[]);

    // The next start moves what that run wrote
    let store = LocalStore::open_in(
        env.path("appdata/disnans"),
        env.path("localappdata/disnans"),
        env.path("works/disnans"),
    )
    .unwrap();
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
fn android_tries_a_failed_move_once_a_run_too() {
    let env = Env::new();
    env.previous_version();
    env.write("config/devices.json", "{broken");
    let store = LocalStore::open_android(env.temp.path()).unwrap();
    assert!(store.notice().is_some());

    env.write("config/devices.json", r#"{"schema_version":1,"ids":{}}"#);
    let store = LocalStore::open_android(env.temp.path()).unwrap();
    assert!(store.notice().is_some());
    assert_eq!(store.logs_dir(), None);
}

#[test]
fn the_default_places_are_removed_by_the_run_after_the_one_which_moves() {
    let env = Env::new();
    env.previous_version_in("appdata/disnans", "localappdata/disnans");
    env.run_with_defaults("moving", &[]);
    env.run_with_defaults("moved", &[]);
}

#[test]
fn an_overridden_folder_does_not_make_the_new_folder() {
    let config = ("DISNANS_CLIENT_CONFIG_DIR", "override/config");
    let data = ("DISNANS_CLIENT_DATA_DIR", "override/data");
    for overrides in [&[config, data][..], &[config], &[data]] {
        let env = Env::new();
        env.run_with_defaults("override", overrides);
        assert!(!env.path("works").exists(), "{overrides:?}");
        assert!(!env.path("home/.3pino-works").exists(), "{overrides:?}");
    }
}

#[test]
fn default_locations_subprocess() {
    // Also discovered by the normal runner; only the spawned instances do anything.
    let Some(root) = std::env::var_os("DISNANS_DEFAULTS_TEST_ROOT") else {
        return;
    };
    let root = PathBuf::from(root);
    let store = LocalStore::open_default().unwrap();
    let old_config_file = root.join("appdata/disnans/config.json");
    match std::env::var("DISNANS_DEFAULTS_TEST_CASE")
        .unwrap()
        .as_str()
    {
        // The run which moves removes nothing, however often it opens the store
        "moving" => {
            let store = LocalStore::open_default().unwrap();
            assert_eq!(store.notice(), None);
            let done = store.remove_old(&root, None, &|_| None);
            assert_eq!(done, Err(Refused::NotMoved));
            assert!(old_config_file.is_file());
        }
        // A later run with THREEPINO_WORKS_HOME, as this process has, and then without it
        "moved" => {
            assert_eq!(store.remove_old_at_start(None), None);
            let done = store.remove_old(&root, None, &app_paths::old::process_env);
            assert_eq!(done, Err(Refused::Replaced));
            assert!(old_config_file.is_file());
            store.remove_old(&root, None, &|_| None).unwrap();
            assert!(!old_config_file.exists());
        }
        "once" => {
            assert_eq!(store.logs_dir(), None);
            assert!(store.notice().is_some());
            // What stopped the move is gone, but this run stays with the old folders
            fs::write(
                root.join("appdata/disnans/devices.json"),
                format!(r#"{{"schema_version":1,"ids":{{"tauri":"{TAURI_ID}"}}}}"#),
            )
            .unwrap();
            let store = LocalStore::open_default().unwrap();
            assert!(store.notice().is_some());
            assert_eq!(store.logs_dir(), None);
            fs::write(
                root.join("appdata/disnans/config.json"),
                old_config("http://changed:1"),
            )
            .unwrap();
            store.save_draft(&key("u1"), Some("while failed")).unwrap();
            assert!(!root.join("works/disnans/settings.jsonc").exists());
            assert!(
                !root
                    .join("works/disnans/local/migration-state.json")
                    .exists()
            );
        }
        "override" => {
            assert_eq!(store.logs_dir(), None);
            store.save_draft(&key("u1"), Some("a")).unwrap();
            store.device_id(Surface::Tauri).unwrap();
        }
        case => panic!("unknown case {case}"),
    }
    fs::write(root.join("ran"), "").unwrap();
}

#[test]
fn broken_settings_are_not_overwritten() {
    let env = Env::new();
    env.previous_version();
    let store = env.open();
    store.server_url().unwrap();
    let broken = "{ \"server_url\": \"http://x\" ";
    fs::write(env.unified("settings.jsonc"), broken).unwrap();
    // What an older version saves since is not copied over the broken file
    env.old_saves_server("http://other:1");

    assert!(matches!(
        store.server_setting(),
        Err(StoreError::Settings { .. })
    ));
    assert_eq!(
        fs::read_to_string(env.unified("settings.jsonc")).unwrap(),
        broken
    );
    assert_eq!(
        env.old().server_url().unwrap().as_deref(),
        Some("http://other:1")
    );
    // The rest keeps working
    assert_eq!(store.device_id(Surface::Tauri).unwrap(), TAURI_ID);
    store.save_draft(&key("u1"), Some("still")).unwrap();

    for unreadable in ["", r#"{"schemaVersion":2}"#, r#"{"server_url":5}"#] {
        fs::write(env.unified("settings.jsonc"), unreadable).unwrap();
        assert!(store.server_setting().is_err(), "{unreadable:?}");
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

    // An older version's change is written into the file
    env.age();
    env.old_saves_server("http://third:1");
    assert_eq!(
        store.server_url().unwrap().as_deref(),
        Some("http://third:1")
    );
    let text = fs::read_to_string(env.unified("settings.jsonc")).unwrap();
    assert!(text.starts_with("// mine\n"), "{text}");
    assert!(text.contains("\"http://third:1\", // home"), "{text}");
    assert!(text.contains("\"extra\": 1"), "{text}");

    // A removed line is a cleared address
    fs::write(env.unified("settings.jsonc"), "{}\n").unwrap();
    assert_eq!(store.server_setting().unwrap(), StoredValue::Cleared);
}

#[test]
fn what_an_older_version_changes_is_taken_over_item_by_item() {
    let env = Env::new();
    env.previous_version();
    let store = env.open();
    env.edit_settings_server("http://new:1");
    store.server_url().unwrap();
    store
        .save_draft(&key("u1"), Some("from the new one"))
        .unwrap();
    store.save_draft(&key("u2"), Some("also new")).unwrap();
    env.age();

    // Downgraded: the older version changes one draft and makes its CLI device
    let old = env.old();
    old.save_draft(&key("u1"), Some("from the old one"))
        .unwrap();
    let cli = old.device_id(Surface::Cli).unwrap();

    let store = env.open();
    assert_eq!(store.device_id(Surface::Cli).unwrap(), cli);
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
    env.old_saves_server("http://old:2");
    let store = env.open();
    assert_eq!(store.server_url().unwrap().as_deref(), Some("http://old:2"));
    assert_eq!(
        env.json(".3pino-works/disnans/settings.jsonc")["server_url"],
        "http://old:2"
    );
}

#[test]
fn an_older_version_saving_what_it_had_does_not_undo_a_hand_edit() {
    let env = Env::new();
    env.previous_version();
    env.open().server_url().unwrap();
    env.write(
        ".3pino-works/disnans/settings.jsonc",
        r#"{"schemaVersion":1,"server_url":"http://hand:1"}"#,
    );
    env.age();
    // Written later, but with what both sides held before the edit
    env.old_saves_server(SERVER);

    assert_eq!(
        env.open().server_url().unwrap().as_deref(),
        Some("http://hand:1")
    );
}

#[test]
fn when_both_sides_change_the_server_the_newer_one_is_used() {
    let env = Env::new();
    env.previous_version();
    env.open().server_url().unwrap();
    let edit = |server: &str| env.edit_settings_server(server);
    let both = |expected: &str| {
        assert_eq!(env.open().server_url().unwrap().as_deref(), Some(expected));
        assert_eq!(
            env.json(".3pino-works/disnans/settings.jsonc")["server_url"],
            expected
        );
    };

    edit("http://new:1");
    env.age();
    env.old_saves_server("http://old:2");
    both("http://old:2");

    env.old_saves_server("http://old:3");
    env.age();
    edit("http://new:4");
    both("http://new:4");
}

#[test]
fn the_start_after_the_move_removes_the_old_files() {
    let env = Env::new();
    env.previous_version();
    env.leave_other_files();
    let all = env.old_files();
    let store = env.open();
    assert_eq!(
        env.remove(&store),
        Err(Refused::NotMoved),
        "not in the run which moves"
    );
    // The move made a lock for each draft
    assert!(all.iter().all(|file| env.path(file).is_file()));

    let store = env.open();
    let done = env.remove(&store).unwrap();
    // The data folder holds the program
    assert_eq!((done.left, done.failed), (1, vec![]));
    assert_eq!(env.old_files(), ["data/disnans.exe"]);
    assert!(!env.path("config").exists() && !env.path("data/drafts").exists());
    // The window-state plugin makes this one again at every end of the app
    assert!(env.path("app").is_dir());
    assert!(env.retired());

    let store = env.open();
    assert_eq!(store.server_url().unwrap().as_deref(), Some(SERVER));
    assert_eq!(
        store.load_draft(&key("u1")).unwrap().as_deref(),
        Some("打ちかけ")
    );
    assert_eq!(
        store.load_draft_state(&key("u2")).unwrap(),
        StoredValue::Cleared
    );
    assert_eq!(store.device_id(Surface::Tauri).unwrap(), TAURI_ID);
    assert_eq!(store.device_id(Surface::Tui).unwrap(), TUI_ID);
    assert_eq!(env.remove(&store).unwrap().removed, 0);
}

#[test]
fn what_an_older_version_changed_is_taken_over_before_the_removal() {
    let (env, store) = Env::moved();
    env.age();
    env.old()
        .save_draft(&key("u1"), Some("from the old one"))
        .unwrap();
    let cli = env.old().device_id(Surface::Cli).unwrap();
    env.old_saves_server("http://old:2");

    env.remove(&store).unwrap();
    assert_eq!(env.old_files(), Vec::<String>::new());
    let store = env.open();
    assert_eq!(store.server_url().unwrap().as_deref(), Some("http://old:2"));
    assert_eq!(
        store.load_draft(&key("u1")).unwrap().as_deref(),
        Some("from the old one")
    );
    assert_eq!(store.device_id(Surface::Cli).unwrap(), cli);
}

#[test]
fn nothing_is_taken_over_once_the_removal_has_begun() {
    let (env, store) = Env::moved();
    env.remove(&store).unwrap();
    // An older version which runs again finds nothing and starts anew
    let old = env.old();
    old.save_draft(&key("u1"), Some("written later")).unwrap();
    old.device_id(Surface::Tui).unwrap();
    old.device_id(Surface::Cli).unwrap();
    env.old_saves_server("http://old:9");
    env.write("app/.window-state.json", r#"{"main":{"width":700}}"#);

    let store = env.open();
    assert_eq!(store.server_url().unwrap().as_deref(), Some(SERVER));
    assert_eq!(
        store.load_draft(&key("u1")).unwrap().as_deref(),
        Some("打ちかけ")
    );
    assert_eq!(store.existing_device_id(Surface::Cli).unwrap(), None);
    assert_eq!(store.device_id(Surface::Tui).unwrap(), TUI_ID);
    store
        .window_state_path(&env.path("app/.window-state.json"))
        .unwrap();
    assert!(!env.unified("local/window-state.json").exists());

    // And they go again
    env.remove(&store).unwrap();
    assert_eq!(env.old_files(), Vec::<String>::new());
}

#[test]
fn nothing_goes_while_a_variable_replaces_a_folder() {
    for set in [
        "THREEPINO_WORKS_HOME",
        "DISNANS_CLIENT_CONFIG_DIR",
        "DISNANS_CLIENT_DATA_DIR",
    ] {
        let (env, store) = Env::moved();
        let before = env.old_files();
        let done = env.remove_with(&store, &|name| (name == set).then(|| "elsewhere".into()));
        assert_eq!(done, Err(Refused::Replaced), "{set}");
        assert_eq!(env.old_files(), before, "{set}");
        assert!(!env.retired());
    }
}

#[test]
fn nothing_goes_outside_the_home_folder() {
    let (env, store) = Env::moved();
    let before = env.old_files();
    // A run with only HOME changed
    let other = env.path("other-home");
    fs::create_dir(&other).unwrap();
    let done = store.remove_old(&other, None, &|_| None);
    assert_eq!(done, Err(Refused::OutsideHome));
    assert_eq!(env.old_files(), before);
    assert!(!env.retired());
}

#[test]
fn nothing_goes_while_the_old_folders_are_in_use() {
    let env = Env::new();
    env.previous_version();
    env.write("config/devices.json", "{broken");
    env.open();
    let store = env.open();
    assert!(store.notice().is_some());
    let before = env.old_files();
    assert_eq!(env.remove(&store), Ok(Removed::default()));
    assert_eq!(env.old_files(), before);
}

#[test]
fn an_old_file_stays_while_ours_cannot_stand_in_for_it() {
    let (env, store) = Env::moved();
    fs::write(env.unified("settings.jsonc"), "{ broken").unwrap();
    fs::write(env.unified("local/device.json"), "{broken").unwrap();
    fs::write(env.unified(&format!("drafts/{DRAFT_U1}")), "{broken").unwrap();
    // One which was never readable
    env.write(&format!("data/drafts/{DRAFT_U2}"), "{broken");

    env.remove(&store).unwrap();
    assert_eq!(
        env.old_files(),
        [
            "config/config.json".to_owned(),
            "config/devices.json".to_owned(),
            format!("data/drafts/{DRAFT_U2}"),
            format!("data/drafts/{DRAFT_U1}"),
        ]
    );
}

#[test]
fn nothing_goes_while_an_old_file_cannot_be_read() {
    let (env, store) = Env::moved();
    let before = env.old_files();
    let draft = env.path(&format!("data/drafts/{DRAFT_U1}"));
    #[cfg(unix)]
    let readable = |on: bool| {
        use std::os::unix::fs::PermissionsExt;
        let mode = if on { 0o600 } else { 0o000 };
        fs::set_permissions(&draft, fs::Permissions::from_mode(mode)).unwrap();
    };
    #[cfg(unix)]
    readable(false);
    #[cfg(windows)]
    let open = {
        use std::os::windows::fs::OpenOptionsExt;
        fs::File::options()
            .read(true)
            .share_mode(0)
            .open(&draft)
            .unwrap()
    };

    assert_eq!(env.remove(&store), Ok(Removed::default()));
    assert_eq!(env.old_files(), before);
    assert!(!env.retired());

    #[cfg(unix)]
    readable(true);
    #[cfg(windows)]
    drop(open);
    env.remove(&store).unwrap();
    assert_eq!(env.old_files(), Vec::<String>::new());
}

#[test]
fn nothing_goes_from_an_old_folder_which_is_a_link() {
    let (env, store) = Env::moved();
    // Kept with the user's dotfiles
    fs::rename(env.path("config"), env.path("dotfiles")).unwrap();
    link_dir(&env.path("dotfiles"), &env.path("config"));

    env.remove(&store).unwrap();
    for name in ["config.json", "devices.json", "config.lock", "devices.lock"] {
        assert!(env.path("dotfiles").join(name).is_file(), "{name}");
    }
    // The data folder is no link
    assert!(!env.path("data").exists());
}

#[test]
fn what_cannot_be_removed_goes_at_a_later_start() {
    let (env, store) = Env::moved();
    let draft = env.path(&format!("data/drafts/{DRAFT_U1}"));
    let held = Unwritable::new(&draft);
    let done = env.remove(&store).unwrap();
    assert!(!done.failed.is_empty(), "{done:?}");
    assert!(draft.is_file());
    assert!(!env.path("config").exists());

    drop(held);
    let done = env.remove(&env.open()).unwrap();
    assert!(done.failed.is_empty(), "{done:?}");
    assert_eq!(env.old_files(), Vec::<String>::new());
}

/// A new install has no `settings.jsonc`. Retired old folders hold nothing (using them would make a second device),
/// so the unified folder is used also while its record cannot be read
#[test]
fn a_broken_record_after_the_removal_keeps_the_unified_folder() {
    let (env, store) = Env::moved();
    env.remove(&store).unwrap();
    fs::remove_file(env.unified("settings.jsonc")).unwrap();
    fs::write(env.unified("local/migration-state.json"), "{broken").unwrap();
    let store = env.try_open().unwrap();
    assert!(store.notice().is_some());
    assert_eq!(
        store.load_draft(&key("u1")).unwrap().as_deref(),
        Some("打ちかけ")
    );
    assert_eq!(store.device_id(Surface::Tauri).unwrap(), TAURI_ID);
    store.save_draft(&key("u1"), Some("next")).unwrap();
    assert!(!env.path("config").exists());
}

#[test]
fn a_draft_cleared_on_one_side_is_not_brought_back_by_the_other() {
    let env = Env::new();
    env.previous_version();
    let store = env.open();

    // Sent from the new version: the older text is not brought back
    store.save_draft(&key("u1"), None).unwrap();
    assert_eq!(
        store.load_draft_state(&key("u1")).unwrap(),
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
        store.logs_dir(),
        Some(env.path("files/3pino-works/disnans/logs"))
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
