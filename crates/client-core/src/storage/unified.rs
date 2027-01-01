//! The unified folder (`~/.3pino-works/disnans/`, on Android `filesDir/3pino-works/disnans/`).
//!
//! The new folder is the one in use, and the only one written. What a version before changed in the old folders is
//! taken over before it is read here, until a later start removes them ([`Unified::remove_old`]). From then on nothing
//! is taken over: a version before which runs again starts anew there, and its first settings would replace the
//! present ones.
//!
//! - `settings.jsonc`: the server URL. Whether the old file changed is told by what it held last (`local/state.json`).
//! - `drafts/<sha256>.json`: one file per draft; the newer file wins (a cleared draft is a file too).
//! - `local/device.json`: the device IDs (of both sides together, ours first) and the GUI's device name.
//!
//! Every operation holds `local/store.lock`, then the lock older versions take for the old file.

use std::{
    collections::{BTreeMap, btree_map::Entry},
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
};

use app_paths::{
    AppPaths,
    fs::WriteIfUnchanged,
    migrate::{ActiveSide, ItemOutcome, MigrateItem},
    old::{Earlier, Item, Places, Refused, Removed},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use super::{
    CONFIG_FILE, ConfigFile, DEVICES_FILE, DevicesFile, DraftFile, FileLock, STORAGE_SCHEMA,
    StoreError, StoredValue, atomic_replace, check_schema, device_name_value, is_valid_device_id,
    new_device_id, read_config_file, read_devices_file, read_draft_file, write_draft_file,
};
use crate::ServerUrl;

pub(super) const APP_ID: &str = "disnans";
/// Recorded in `local/migration-state.json` once the old data is in place. Never change these.
const SETTINGS_ID: &str = "settings";
const DEVICE_ID: &str = "device";
const STATE_ID: &str = "state";
const SETTINGS_SCHEMA: u64 = 1;
const SERVER_KEY: &str = "server_url";
/// The start of the name of the folder in `local/` where converted files wait to be placed
const STAGING: &str = ".moving-";

pub(super) struct Unified {
    app: AppPaths,
    old_config: PathBuf,
    old_data: PathBuf,
    /// Whether the move was recorded before this run
    pub(super) earlier: Earlier,
}

/// How taking over one old file went
#[derive(Clone, Copy, PartialEq, Eq)]
enum Taken {
    /// The new folder holds what it had: it may go
    Done,
    /// It cannot be taken over: it stays
    No,
    /// It could not be looked at now: nothing is removed, and a later start tries again
    Later,
}

/// What `settings.jsonc` says about the server
enum Settings {
    NoFile,
    NoKey,
    Server(StoredValue<String>),
}

/// `local/state.json`: what the two sides last agreed on
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct State {
    schema_version: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    server: Option<Recorded>,
    #[serde(skip_serializing_if = "Option::is_none")]
    device_name: Option<Recorded>,
    /// Digest of the old window state file that was taken over
    #[serde(skip_serializing_if = "Option::is_none")]
    window_state: Option<String>,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            schema_version: STORAGE_SCHEMA,
            server: None,
            device_name: None,
            window_state: None,
            rest: Map::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Recorded {
    value: Option<String>,
}

impl Recorded {
    fn of(setting: &StoredValue<String>) -> Option<Self> {
        (*setting != StoredValue::Missing).then(|| Self {
            value: text(setting),
        })
    }

    fn setting(&self) -> StoredValue<String> {
        self.value
            .clone()
            .map_or(StoredValue::Cleared, StoredValue::Value)
    }
}

#[derive(Serialize, Deserialize)]
struct DeviceFile {
    schema_version: u32,
    /// surface (`tauri` and so on) → device ID
    #[serde(default)]
    ids: BTreeMap<String, String>,
    /// The GUI's device name; absent for the OS name
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

impl Default for DeviceFile {
    fn default() -> Self {
        Self {
            schema_version: STORAGE_SCHEMA,
            ids: BTreeMap::new(),
            name: None,
            rest: Map::new(),
        }
    }
}

impl Unified {
    /// Use the unified folder, moving the old folders' data there the first time. Also returns a note for the log.
    pub(super) fn open(
        root: PathBuf,
        old_config: &Path,
        old_data: &Path,
    ) -> Result<(Self, Option<String>), StoreError> {
        let app = AppPaths::from_root(root)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e.to_string()))?;
        let unified = Self {
            earlier: earlier_move(&app),
            app,
            old_config: old_config.to_path_buf(),
            old_data: old_data.to_path_buf(),
        };
        let note = match app_paths::migrate::active_side(&unified.app, SETTINGS_ID) {
            Ok(ActiveSide::New) => None,
            Ok(ActiveSide::Legacy) => unified.move_in()?,
            // A record that cannot be read: once the new settings are there, or the old folders are retired (a new
            // install has no settings), the old data is not taken up again
            Err(e) if unified.app.settings_jsonc().is_file() || unified.retired() => {
                Some(format!("the record of the move cannot be read: {e}"))
            }
            Err(e) => return Err(e.into()),
        };
        app_paths::fs::ensure_dir(&unified.app.local_dir())?;
        app_paths::fs::ensure_dir(&unified.drafts_dir())?;
        Ok((unified, note))
    }

    pub(super) fn logs_dir(&self) -> PathBuf {
        self.app.logs_dir()
    }

    fn drafts_dir(&self) -> PathBuf {
        self.app.root().join("drafts")
    }

    /// Whether the old folders are retired: nothing is taken over from them then
    fn retired(&self) -> bool {
        app_paths::old::retired(&self.app)
    }

    /// The old drafts folder, while there is one and what is in it is still taken over
    fn old_drafts_dir(&self) -> Option<PathBuf> {
        let dir = self.old_data.join("drafts");
        (!self.retired() && dir.is_dir()).then_some(dir)
    }

    /// The lock older versions take in the old config folder; `None` when there is nothing to take over there
    fn old_lock(&self, name: &str) -> Option<FileLock> {
        if self.retired() || !self.old_config.is_dir() {
            return None;
        }
        FileLock::acquire(&self.old_config.join(name)).ok()
    }

    fn lock(&self) -> Result<FileLock, StoreError> {
        let local = self.app.local_dir();
        app_paths::fs::ensure_dir(&local)?;
        FileLock::acquire(&local.join("store.lock"))
    }

    fn move_in(&self) -> Result<Option<String>, StoreError> {
        let local = self.app.local_dir();
        app_paths::fs::ensure_dir(&self.drafts_dir())?;
        let _lock = self.lock()?;
        if app_paths::migrate::active_side(&self.app, SETTINGS_ID)? == ActiveSide::New {
            return Ok(None);
        }
        // What is behind a link that leads nowhere (a disk that is not there) is not taken as missing, so nothing is
        // recorded and no second device is made. Nothing is made in the old folders
        let old_drafts = self.old_data.join("drafts");
        let has_config = old_folder(&self.old_config)?;
        old_folder(&old_drafts)?;
        let _locks = if has_config {
            Some((
                FileLock::acquire(&self.old_config.join("config.lock"))?,
                FileLock::acquire(&self.old_config.join("devices.lock"))?,
            ))
        } else {
            None
        };
        let config = read_config_file(&self.old_config.join(CONFIG_FILE))?;
        let devices = read_devices_file(&self.old_config.join(DEVICES_FILE))?;
        // Drafts first: copies left by a run that fails later are harmless (the next one takes the newer file)
        for name in draft_names(&old_drafts)? {
            self.sync_draft(&name)?;
        }
        remove_staging(&local);
        let staging = local.join(format!("{STAGING}{}", std::process::id()));
        let placed = self.place(&staging, config, devices);
        remove_staging(&local);
        placed
    }

    /// Convert the old files in `staging`, then place and record them together. Old files that are not there make
    /// nothing, so that what is already in the new folder stays.
    fn place(
        &self,
        staging: &Path,
        config: Option<ConfigFile>,
        devices: Option<DevicesFile>,
    ) -> Result<Option<String>, StoreError> {
        let settings = staging.join("settings.jsonc");
        let device = staging.join("device.json");
        let state = staging.join("state.json");
        if let Some(config) = config {
            let server = match config.server_url {
                Some(url) => Some(ServerUrl::parse(&url)?.as_str().to_owned()),
                None => None,
            };
            app_paths::fs::atomic_write(&settings, &initial_settings(server.as_deref()))?;
            write_json(
                &state,
                &State {
                    server: Some(Recorded { value: server }),
                    ..State::default()
                },
            )?;
        }
        if let Some(devices) = devices {
            write_json(
                &device,
                &DeviceFile {
                    ids: devices.ids,
                    ..DeviceFile::default()
                },
            )?;
        }
        let items = [
            MigrateItem::new(SETTINGS_ID, [settings], self.app.settings_jsonc()),
            MigrateItem::new(DEVICE_ID, [device], self.app.device_json()),
            MigrateItem::new(STATE_ID, [state], self.app.state_json()),
        ];
        let report = app_paths::migrate::migrate_files(&self.app, &items)?;
        let mut kept = Vec::new();
        let mut failed = Vec::new();
        for item in &report.items {
            match &item.outcome {
                ItemOutcome::Copied {
                    backed_up_to: Some(path),
                } => kept.push(path.display().to_string()),
                ItemOutcome::Failed { message } => {
                    failed.push(format!("{}: {message}", item.dst.display()));
                }
                _ => {}
            }
        }
        if !report.completed {
            return Err(std::io::Error::other(format!(
                "could not move the data ({})",
                failed.join(", ")
            ))
            .into());
        }
        Ok((!kept.is_empty())
            .then(|| format!("files already there were kept as {}", kept.join(", "))))
    }

    fn read_settings(&self) -> Result<Settings, StoreError> {
        let path = self.app.settings_jsonc();
        let broken = |message: String| StoreError::Settings {
            path: path.clone(),
            message,
        };
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Settings::NoFile),
            Err(e) => return Err(broken(e.to_string())),
        };
        let value: Value = app_paths::jsonc::parse(&bytes).map_err(|e| broken(e.to_string()))?;
        let Value::Object(map) = value else {
            return Err(broken("not a JSON object".into()));
        };
        if map
            .get("schemaVersion")
            .is_some_and(|v| v.as_u64() != Some(SETTINGS_SCHEMA))
        {
            return Err(broken("unsupported schemaVersion".into()));
        }
        Ok(match map.get(SERVER_KEY) {
            None => Settings::NoKey,
            Some(Value::Null) => Settings::Server(StoredValue::Cleared),
            Some(Value::String(url)) if url.trim().is_empty() => {
                Settings::Server(StoredValue::Cleared)
            }
            Some(Value::String(url)) => {
                let url = ServerUrl::parse(url)
                    .map_err(|e| broken(format!("invalid {SERVER_KEY}: {e}")))?;
                Settings::Server(StoredValue::Value(url.as_str().to_owned()))
            }
            Some(_) => return Err(broken(format!("{SERVER_KEY} must be a string or null"))),
        })
    }

    /// Set `server_url`, keeping the comments and the other entries. A broken file is left as it is.
    fn write_settings(&self, server: Option<&str>) -> Result<(), StoreError> {
        let path = self.app.settings_jsonc();
        if !path.exists()
            && app_paths::fs::atomic_write_if_unchanged(&path, None, &initial_settings(server))?
                == WriteIfUnchanged::Written
        {
            return Ok(());
        }
        app_paths::jsonc::update_file(&path, SERVER_KEY, &json!(server))
            .map(drop)
            .map_err(|e| StoreError::Settings {
                path,
                message: e.to_string(),
            })
    }

    /// Take over what an older version changed in the old `config.json`, and return the server URL in use. The caller
    /// holds the locks, and writes `state`. `old_usable`: the old file may be taken over.
    fn sync_server(
        &self,
        state: &mut State,
        old_usable: bool,
    ) -> Result<StoredValue<String>, StoreError> {
        let last = state.server.as_ref().map(Recorded::setting);
        let new = match self.read_settings()? {
            Settings::NoFile => StoredValue::Missing,
            // A line the user removed is a cleared address, once there was one
            Settings::NoKey if last.is_some() => StoredValue::Cleared,
            Settings::NoKey => StoredValue::Missing,
            Settings::Server(value) => value,
        };
        if !old_usable {
            return Ok(new);
        }
        let old_path = self.old_config.join(CONFIG_FILE);
        // One which is not there or cannot be read says nothing
        let Ok(Some(config)) = read_config_file(&old_path) else {
            return Ok(new);
        };
        let old = config
            .server_url
            .map_or(StoredValue::Cleared, StoredValue::Value);
        let from_old = match (&new, &old) {
            (new, old) if new == old => false,
            (StoredValue::Missing, _) => true,
            // The side that changed since the old file was last looked at; the newer file when both did (or it is not
            // known)
            _ if last.as_ref() == Some(&old) => false,
            _ if last.as_ref() == Some(&new) => true,
            _ => newer(&old_path, &self.app.settings_jsonc()),
        };
        state.server = Recorded::of(&old);
        if !from_old {
            return Ok(new);
        }
        self.write_settings(text(&old).as_deref())?;
        Ok(old)
    }

    pub(super) fn server_setting(&self) -> Result<StoredValue<String>, StoreError> {
        let _lock = self.lock()?;
        let old = self.old_lock("config.lock");
        let mut state = self.read_state();
        let before = state.clone();
        let value = self.sync_server(&mut state, old.is_some())?;
        if state != before {
            self.write_state(&state)?;
        }
        Ok(value)
    }

    /// One that cannot be read is started over: it only remembers what was agreed.
    fn read_state(&self) -> State {
        fs::read(self.app.state_json())
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn write_state(&self, state: &State) -> Result<(), StoreError> {
        write_json(&self.app.state_json(), state)
    }

    /// Take over what an older version wrote to this draft. The newer of the two files wins; a cleared draft is a file
    /// too, so a clear is not undone by an older copy. The caller holds the lock.
    fn sync_draft(&self, name: &str) -> Result<Taken, StoreError> {
        let Some(dir) = self.old_drafts_dir() else {
            return Ok(Taken::Done);
        };
        let old = dir.join(name);
        let Ok(_old_lock) = FileLock::acquire(&old.with_extension("lock")) else {
            return Ok(Taken::Later);
        };
        let new = self.drafts_dir().join(name);
        let ours = read_optional(&new)?;
        let Ok(theirs) = read_optional(&old) else {
            return Ok(Taken::Later);
        };
        let whole = match (ours, theirs) {
            (_, None) => true,
            // Also a broken one, so that reading it reports that
            (None, Some(theirs)) => {
                atomic_replace(&new, &theirs)?;
                is_draft(&theirs)
            }
            (Some(ours), Some(theirs)) if ours == theirs => is_draft(&ours),
            (Some(ours), Some(theirs)) => {
                // A broken file is left as it is (reading ours reports it)
                let whole = is_draft(&ours) && is_draft(&theirs);
                if whole && newer(&old, &new) {
                    atomic_replace(&new, &theirs)?;
                }
                whole
            }
        };
        Ok(if whole { Taken::Done } else { Taken::No })
    }

    /// The caller holds the lock.
    fn put_draft(&self, name: &str, body: Option<&str>) -> Result<(), StoreError> {
        let path = self.drafts_dir().join(name);
        // Do not silently replace corrupt or future-version data.
        let _ = read_draft_file(&path)?;
        let body = body.filter(|s| !s.trim().is_empty()).map(str::to_owned);
        write_draft_file(&path, body)
    }

    pub(super) fn load_draft_state(&self, name: &str) -> Result<StoredValue<String>, StoreError> {
        let _lock = self.lock()?;
        self.sync_draft(name)?;
        Ok(match read_draft_file(&self.drafts_dir().join(name))? {
            None => StoredValue::Missing,
            Some(DraftFile { body: None, .. }) => StoredValue::Cleared,
            Some(DraftFile {
                body: Some(body), ..
            }) => StoredValue::Value(body),
        })
    }

    pub(super) fn save_draft(&self, name: &str, body: Option<&str>) -> Result<(), StoreError> {
        let _lock = self.lock()?;
        self.put_draft(name, body)
    }

    pub(super) fn import_draft(&self, name: &str, body: &str) -> Result<bool, StoreError> {
        let _lock = self.lock()?;
        self.sync_draft(name)?;
        if read_draft_file(&self.drafts_dir().join(name))?.is_some() {
            return Ok(false);
        }
        self.put_draft(name, Some(body))?;
        Ok(true)
    }

    fn read_device(&self) -> Result<Option<DeviceFile>, StoreError> {
        let Some(bytes) = read_optional(&self.app.device_json())? else {
            return Ok(None);
        };
        let file: DeviceFile = serde_json::from_slice(&bytes)?;
        check_schema(file.schema_version)?;
        if file.ids.values().any(|id| !is_valid_device_id(id)) {
            return Err(StoreError::InvalidDeviceId);
        }
        Ok(Some(file))
    }

    pub(super) fn device_id(&self, surface: &str) -> Result<String, StoreError> {
        let _lock = self.lock()?;
        let _old_lock = self.old_lock("devices.lock");
        let (old, old_error) = match self.old_devices() {
            Ok(old) => (old, None),
            Err(e) => (None, Some(e)),
        };
        let mut file = self.read_device()?.unwrap_or_default();
        // IDs an older version made after the move
        let mut changed = add_ids(&mut file, old);
        let id = match file.ids.get(surface) {
            Some(id) => id.clone(),
            None => {
                // The old file may hold one: without reading it, no second device is made
                if let Some(e) = old_error {
                    return Err(e);
                }
                let id = new_device_id();
                file.ids.insert(surface.to_owned(), id.clone());
                changed = true;
                id
            }
        };
        if changed {
            write_json(&self.app.device_json(), &file)?;
        }
        Ok(id)
    }

    /// The old `devices.json`, while it is still taken over
    fn old_devices(&self) -> Result<Option<DevicesFile>, StoreError> {
        if self.retired() {
            return Ok(None);
        }
        read_devices_file(&self.old_config.join(DEVICES_FILE))
    }

    pub(super) fn existing_device_id(&self, surface: &str) -> Result<Option<String>, StoreError> {
        if let Some(id) = self
            .read_device()?
            .and_then(|f| f.ids.get(surface).cloned())
        {
            return Ok(Some(id));
        }
        Ok(self
            .old_devices()?
            .and_then(|f| f.ids.get(surface).cloned()))
    }

    pub(super) fn device_name(&self, webview: Option<&str>) -> Result<Option<String>, StoreError> {
        let _lock = self.lock()?;
        let file = self.read_device()?.unwrap_or_default();
        let state = self.read_state();
        let name = match webview.map(device_name_value) {
            None => file.name.clone(),
            Some(theirs) => match &state.device_name {
                // Never compared: a name the WebView holds is the one in use
                None => theirs.or_else(|| file.name.clone()),
                // Changed in the WebView (by an older version)
                Some(last) if last.value != theirs => theirs,
                Some(_) => file.name.clone(),
            },
        };
        self.put_name(file, state, name)
    }

    pub(super) fn set_device_name(&self, name: Option<String>) -> Result<(), StoreError> {
        let _lock = self.lock()?;
        let file = self.read_device()?.unwrap_or_default();
        self.put_name(file, self.read_state(), name).map(drop)
    }

    fn put_name(
        &self,
        mut file: DeviceFile,
        mut state: State,
        name: Option<String>,
    ) -> Result<Option<String>, StoreError> {
        if file.name != name {
            file.name.clone_from(&name);
            write_json(&self.app.device_json(), &file)?;
        }
        let agreed = Some(Recorded {
            value: name.clone(),
        });
        if state.device_name != agreed {
            state.device_name = agreed;
            self.write_state(&state)?;
        }
        Ok(name)
    }

    /// `local/window-state.json`, after copying `old` there when an older version has written it since the last time.
    pub(super) fn window_state_path(&self, old: &Path) -> Result<PathBuf, StoreError> {
        let new = self.app.window_state_json();
        let _lock = self.lock()?;
        if self.retired() {
            return Ok(new);
        }
        let Some(bytes) = read_optional(old)? else {
            return Ok(new);
        };
        let digest = format!("{:x}", Sha256::digest(&bytes));
        let mut state = self.read_state();
        if state.window_state.as_ref() != Some(&digest) || !new.exists() {
            app_paths::fs::atomic_write(&new, &bytes)?;
            state.window_state = Some(digest);
            self.write_state(&state)?;
        }
        Ok(new)
    }

    /// Take over the old `config.json`; [`Taken::Done`] when the new settings can stand in for it.
    fn take_server(&self) -> Taken {
        let _old_lock = self.old_lock("config.lock");
        if !self.retired() {
            match read_config_file(&self.old_config.join(CONFIG_FILE)) {
                Err(StoreError::Io(_)) => return Taken::Later,
                Err(_) => return Taken::No,
                Ok(_) => {}
            }
            let mut state = self.read_state();
            let synced = self.sync_server(&mut state, true);
            if synced.is_err() || self.write_state(&state).is_err() {
                return Taken::No;
            }
        }
        match self.read_settings() {
            Ok(Settings::NoFile) | Err(_) => Taken::No,
            Ok(_) => Taken::Done,
        }
    }

    /// Take over the old `devices.json`; [`Taken::Done`] when the new file can stand in for it.
    fn take_devices(&self) -> Taken {
        let _old_lock = self.old_lock("devices.lock");
        let old = match self.old_devices() {
            Ok(old) => old,
            Err(StoreError::Io(_)) => return Taken::Later,
            Err(_) => return Taken::No,
        };
        let (mut file, missing) = match self.read_device() {
            Ok(Some(file)) => (file, false),
            Ok(None) => (DeviceFile::default(), true),
            Err(StoreError::Io(_)) => return Taken::Later,
            Err(_) => return Taken::No,
        };
        if add_ids(&mut file, old) {
            return match write_json(&self.app.device_json(), &file) {
                Ok(()) => Taken::Done,
                Err(_) => Taken::Later,
            };
        }
        if missing { Taken::No } else { Taken::Done }
    }

    /// Removes what the versions before left in the old folders, after taking over what they changed there.
    /// [`app_paths::old`] says when a file goes.
    pub(super) fn remove_old(
        &self,
        home: &Path,
        window_state: Option<&Path>,
        env: &dyn Fn(&str) -> Option<OsString>,
    ) -> Result<Removed, Refused> {
        let Ok(_lock) = self.lock() else {
            return Ok(Removed::default());
        };
        let config = &self.old_config;
        let drafts = self.old_data.join("drafts");
        let mut later = false;
        let mut done = |taken: Taken| {
            later |= taken == Taken::Later;
            taken == Taken::Done
        };
        // From the first removal on nothing is taken over, so what is there now is taken over first
        let server = done(self.take_server());
        let devices = done(self.take_devices());
        let mut items = vec![
            Item::file(config, config.join(CONFIG_FILE), server),
            Item::file(config, config.join(DEVICES_FILE), devices),
            Item::file(config, config.join("config.lock"), true),
            Item::file(config, config.join("devices.lock"), true),
        ];
        for name in file_names(&drafts) {
            let path = drafts.join(&name);
            let ready = if is_draft_name(&name, ".json") {
                let taken = self.sync_draft(&name).unwrap_or(Taken::Later);
                // Without a take-over, our copy has to be there and readable
                done(taken)
                    && read_draft_file(&self.drafts_dir().join(&name)).is_ok_and(|d| d.is_some())
            } else if is_draft_name(&name, ".lock") || is_temp_name(&name) {
                true
            } else {
                continue;
            };
            items.push(Item::file(&self.old_data, path, ready));
        }
        // Left by a write which was stopped
        for name in file_names(config).into_iter().filter(|n| is_temp_name(n)) {
            items.push(Item::file(config, config.join(name), true));
        }
        if later && !self.retired() {
            return Ok(Removed::default());
        }
        // Only when empty: on Windows the data folder is the one the program is installed in
        items.push(Item::empty_folder(&self.old_data, &drafts));
        items.push(Item::empty_folder(&self.old_data, &self.old_data));
        items.push(Item::empty_folder(config, config));
        // A window position is no loss. Its folder stays: the window-state plugin makes it again
        if let Some(file) = window_state
            && let Some(folder) = file.parent()
        {
            items.push(Item::file(folder, file, true));
        }
        let places = Places {
            app: &self.app,
            earlier: self.earlier,
            home,
            overrides: &["DISNANS_CLIENT_CONFIG_DIR", "DISNANS_CLIENT_DATA_DIR"],
            env,
        };
        app_paths::old::remove(&places, &items)
    }
}

/// [`Earlier`] for a run which begins now
pub(super) fn earlier_move(app: &AppPaths) -> Earlier {
    Earlier::read(app, STATE_ID)
}

/// Whether the old folder `dir` is there. An error when something on the way to it is no folder, such as a link to a
/// disk which is not connected.
fn old_folder(dir: &Path) -> Result<bool, StoreError> {
    for path in dir.ancestors() {
        match fs::symlink_metadata(path) {
            Ok(_) if path.is_dir() => return Ok(path == dir),
            Ok(_) => return Err(std::io::Error::other("storage path is not a directory").into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(false)
}

/// Add the IDs of the surfaces `file` lacks; whether it changed.
fn add_ids(file: &mut DeviceFile, old: Option<DevicesFile>) -> bool {
    let mut changed = false;
    for (name, id) in old.into_iter().flat_map(|old| old.ids) {
        if let Entry::Vacant(entry) = file.ids.entry(name) {
            entry.insert(id);
            changed = true;
        }
    }
    changed
}

fn initial_settings(server: Option<&str>) -> Vec<u8> {
    let value = json!({ "schemaVersion": SETTINGS_SCHEMA, SERVER_KEY: server });
    format!("{value:#}\n").into_bytes()
}

fn text(setting: &StoredValue<String>) -> Option<String> {
    match setting {
        StoredValue::Value(value) => Some(value.clone()),
        StoredValue::Missing | StoredValue::Cleared => None,
    }
}

fn read_optional(path: &Path) -> Result<Option<Vec<u8>>, StoreError> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<(), StoreError> {
    app_paths::fs::atomic_write(path, &serde_json::to_vec_pretty(value)?)?;
    Ok(())
}

fn is_draft(bytes: &[u8]) -> bool {
    serde_json::from_slice::<DraftFile>(bytes).is_ok_and(|d| d.schema_version == STORAGE_SCHEMA)
}

fn newer(a: &Path, b: &Path) -> bool {
    let modified = |path: &Path| fs::metadata(path).and_then(|m| m.modified()).ok();
    modified(a) > modified(b)
}

fn draft_names(dir: &Path) -> Result<Vec<String>, StoreError> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let mut names = Vec::new();
    for entry in entries {
        let name = entry?.file_name();
        if let Some(name) = name.to_str()
            && is_draft_name(name, ".json")
        {
            names.push(name.to_owned());
        }
    }
    Ok(names)
}

/// `<sha256>` and `suffix`: a draft (`.json`) or its lock (`.lock`)
fn is_draft_name(name: &str, suffix: &str) -> bool {
    name.strip_suffix(suffix)
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// What [`atomic_replace`] writes into before the rename
fn is_temp_name(name: &str) -> bool {
    name.strip_prefix(".tmp")
        .is_some_and(|rest| rest.len() == 6 && rest.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// The names in `dir`; none when it cannot be read
fn file_names(dir: &Path) -> Vec<String> {
    let entries = fs::read_dir(dir).into_iter().flatten().flatten();
    let mut names: Vec<String> = entries
        .filter_map(|entry| entry.file_name().into_string().ok())
        .collect();
    names.sort();
    names
}

fn remove_staging(local: &Path) {
    let Ok(entries) = fs::read_dir(local) else {
        return;
    };
    for entry in entries.flatten() {
        if entry.file_name().to_string_lossy().starts_with(STAGING) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}
