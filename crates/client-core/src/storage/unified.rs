//! The unified folder (`~/.3pino-works/disnans/`, on Android `filesDir/3pino-works/disnans/`).
//!
//! The new folder is the one in use. The old folders keep a copy, because the GUI, TUI and CLI are updated and run on
//! their own, and because Fixplor reads the old `config.json`: what is written here is written there too, and what an
//! older version changed there is taken over before the next read or write.
//!
//! - `settings.jsonc`: the server URL. Which side changed it is told by what both held last (`local/state.json`).
//! - `drafts/<sha256>.json`: one file per draft; the newer file wins (a cleared draft is a file too).
//! - `local/device.json`: the device IDs (of both sides together, ours first) and the GUI's device name.
//!
//! Every operation holds `local/store.lock`, then the lock older versions take for the old file.

use std::{
    collections::{BTreeMap, btree_map::Entry},
    fs,
    path::{Path, PathBuf},
};

use app_paths::{
    AppPaths,
    fs::WriteIfUnchanged,
    migrate::{ActiveSide, ItemOutcome, MigrateItem},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use super::{
    CONFIG_FILE, ConfigFile, DEVICES_FILE, DevicesFile, DraftFile, FileLock, STORAGE_SCHEMA,
    StoreError, StoredValue, atomic_replace, check_schema, create_private_dir, device_name_value,
    is_valid_device_id, new_device_id, read_config_file, read_devices_file, read_draft_file,
    write_config_file, write_draft_file,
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
            app,
            old_config: old_config.to_path_buf(),
            old_data: old_data.to_path_buf(),
        };
        let note = match app_paths::migrate::active_side(&unified.app, SETTINGS_ID) {
            Ok(ActiveSide::New) => None,
            Ok(ActiveSide::Legacy) => unified.move_in()?,
            // A record that cannot be read: once the new settings are there, the old data is not taken up again
            Err(e) if unified.app.settings_jsonc().is_file() => {
                Some(format!("the record of the move cannot be read: {e}"))
            }
            Err(e) => return Err(e.into()),
        };
        app_paths::fs::ensure_dir(&unified.app.local_dir())?;
        app_paths::fs::ensure_dir(&unified.drafts_dir())?;
        Ok((unified, note))
    }

    pub(super) fn settings_path(&self) -> PathBuf {
        self.app.settings_jsonc()
    }

    pub(super) fn logs_dir(&self) -> PathBuf {
        self.app.logs_dir()
    }

    /// What is wrong with `settings.jsonc`, without its path
    pub(super) fn settings_error(&self) -> Option<String> {
        self.read_settings().err().map(|e| match e {
            StoreError::Settings { message, .. } => message,
            other => other.to_string(),
        })
    }

    fn drafts_dir(&self) -> PathBuf {
        self.app.root().join("drafts")
    }

    /// The old drafts folder, when an older version made one
    fn old_drafts_dir(&self) -> Option<PathBuf> {
        let dir = self.old_data.join("drafts");
        dir.is_dir().then_some(dir)
    }

    fn lock(&self) -> Result<FileLock, StoreError> {
        let local = self.app.local_dir();
        app_paths::fs::ensure_dir(&local)?;
        FileLock::acquire(&local.join("store.lock"))
    }

    // ---- The move ----

    fn move_in(&self) -> Result<Option<String>, StoreError> {
        let local = self.app.local_dir();
        app_paths::fs::ensure_dir(&self.drafts_dir())?;
        let _lock = self.lock()?;
        if app_paths::migrate::active_side(&self.app, SETTINGS_ID)? == ActiveSide::New {
            return Ok(None);
        }
        // Opened as older versions open them: what is behind a link that leads nowhere (a disk that is not there)
        // is not taken as missing, so nothing is recorded and no second device is made
        create_private_dir(&self.old_config)?;
        create_private_dir(&self.old_data)?;
        // The old drafts folder is not made: it is only used when it is there
        let old_drafts = self.old_data.join("drafts");
        if fs::symlink_metadata(&old_drafts).is_ok() {
            create_private_dir(&old_drafts)?;
        }
        let _config = FileLock::acquire(&self.old_config.join("config.lock"))?;
        let _devices = FileLock::acquire(&self.old_config.join("devices.lock"))?;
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

    // ---- The server URL ----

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

    /// Bring both sides to the same server URL and return it. The caller holds the locks, and writes `state`.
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
        let old_path = self.old_config.join(CONFIG_FILE);
        // An old file that cannot be read says nothing, and is not written over
        let Ok(old) = read_config_file(&old_path) else {
            return Ok(new);
        };
        if !old_usable {
            return Ok(new);
        }
        let old = match old {
            None => StoredValue::Missing,
            Some(config) => config
                .server_url
                .map_or(StoredValue::Cleared, StoredValue::Value),
        };
        let from_old = match (&new, &old) {
            (new, old) if new == old => false,
            (StoredValue::Missing, _) => true,
            (_, StoredValue::Missing) => false,
            // The side that changed since they last agreed; the newer file when both did (or it is not known)
            _ if last.as_ref() == Some(&old) => false,
            _ if last.as_ref() == Some(&new) => true,
            _ => newer(&old_path, &self.app.settings_jsonc()),
        };
        let agreed = if from_old {
            self.write_settings(text(&old).as_deref())?;
            old
        } else {
            if new != old && write_config_file(&old_path, text(&new)).is_err() {
                // Not copied: what they agreed on stays, so that it is copied next time
                return Ok(new);
            }
            new
        };
        state.server = Recorded::of(&agreed);
        Ok(agreed)
    }

    /// Write both sides. The caller holds the locks.
    fn put_server(&self, value: Option<String>, old_usable: bool) -> Result<(), StoreError> {
        self.write_settings(value.as_deref())?;
        let old_path = self.old_config.join(CONFIG_FILE);
        if old_usable
            && read_config_file(&old_path).is_ok()
            && write_config_file(&old_path, value.clone()).is_ok()
        {
            let mut state = self.read_state();
            state.server = Some(Recorded { value });
            self.write_state(&state)?;
        }
        Ok(())
    }

    pub(super) fn server_setting(&self) -> Result<StoredValue<String>, StoreError> {
        let _lock = self.lock()?;
        let old = old_lock(&self.old_config, "config.lock");
        let mut state = self.read_state();
        let before = state.clone();
        let value = self.sync_server(&mut state, old.is_some())?;
        if state != before {
            self.write_state(&state)?;
        }
        Ok(value)
    }

    pub(super) fn set_server_url(&self, value: Option<String>) -> Result<(), StoreError> {
        let _lock = self.lock()?;
        let old = old_lock(&self.old_config, "config.lock");
        // A broken or newer settings.jsonc is not written over
        self.read_settings()?;
        self.put_server(value, old.is_some())
    }

    pub(super) fn import_server(&self, value: Option<String>) -> Result<bool, StoreError> {
        let _lock = self.lock()?;
        let old = old_lock(&self.old_config, "config.lock");
        let mut state = self.read_state();
        if self.sync_server(&mut state, old.is_some())? != StoredValue::Missing {
            self.write_state(&state)?;
            return Ok(false);
        }
        self.put_server(value, old.is_some())?;
        Ok(true)
    }

    pub(super) fn last_known_server(&self) -> Option<String> {
        self.read_state().server.and_then(|r| r.value)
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

    // ---- Drafts ----

    /// Take over what an older version wrote to this draft, or copy what it does not have yet. The newer of the two
    /// files wins; a cleared draft is a file too, so a clear is not undone by an older copy. The caller holds the lock.
    fn sync_draft(&self, name: &str) -> Result<(), StoreError> {
        let Some(dir) = self.old_drafts_dir() else {
            return Ok(());
        };
        let old = dir.join(name);
        let Ok(_old_lock) = FileLock::acquire(&old.with_extension("lock")) else {
            return Ok(());
        };
        let new = self.drafts_dir().join(name);
        let ours = read_optional(&new)?;
        let Ok(theirs) = read_optional(&old) else {
            return Ok(());
        };
        match (ours, theirs) {
            (None, Some(theirs)) => atomic_replace(&new, &theirs)?,
            (Some(ours), None) => {
                let _ = atomic_replace(&old, &ours);
            }
            (Some(ours), Some(theirs)) if ours != theirs => {
                // A broken file is left as it is (reading ours reports it)
                if !is_draft(&ours) || !is_draft(&theirs) {
                    return Ok(());
                }
                if newer(&old, &new) {
                    atomic_replace(&new, &theirs)?;
                } else {
                    let _ = atomic_replace(&old, &ours);
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// Write both sides. The caller holds the lock.
    fn put_draft(&self, name: &str, body: Option<&str>) -> Result<(), StoreError> {
        let path = self.drafts_dir().join(name);
        // Do not silently replace corrupt or future-version data.
        let _ = read_draft_file(&path)?;
        let body = body.filter(|s| !s.trim().is_empty()).map(str::to_owned);
        write_draft_file(&path, body.clone())?;
        if let Some(dir) = self.old_drafts_dir() {
            let old = dir.join(name);
            if let Ok(_old_lock) = FileLock::acquire(&old.with_extension("lock"))
                && read_draft_file(&old).is_ok()
            {
                // The new folder has it; a copy that fails is made on the next read
                let _ = write_draft_file(&old, body);
            }
        }
        Ok(())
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

    // ---- The device ----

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
        let old_writable = old_lock(&self.old_config, "devices.lock");
        let old_path = self.old_config.join(DEVICES_FILE);
        let (old, old_error) = match read_devices_file(&old_path) {
            Ok(old) => (Some(old), None),
            Err(e) => (None, Some(e)),
        };
        let mut file = self.read_device()?.unwrap_or_default();
        let mut changed = false;
        // IDs an older version made after the move
        for (name, id) in old.iter().flatten().flat_map(|old| &old.ids) {
            if let Entry::Vacant(entry) = file.ids.entry(name.clone()) {
                entry.insert(id.clone());
                changed = true;
            }
        }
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
        // The copy, so that older versions use the same IDs
        if old_writable.is_some()
            && let Some(old) = old
            && old.as_ref().map(|old| &old.ids) != Some(&file.ids)
        {
            let copy = DevicesFile {
                schema_version: STORAGE_SCHEMA,
                ids: file.ids,
            };
            let _ = atomic_replace(&old_path, &serde_json::to_vec(&copy)?);
        }
        Ok(id)
    }

    pub(super) fn existing_device_id(&self, surface: &str) -> Result<Option<String>, StoreError> {
        if let Some(id) = self
            .read_device()?
            .and_then(|f| f.ids.get(surface).cloned())
        {
            return Ok(Some(id));
        }
        let old = read_devices_file(&self.old_config.join(DEVICES_FILE))?;
        Ok(old.and_then(|f| f.ids.get(surface).cloned()))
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

    // ---- The window state ----

    /// `local/window-state.json`, after copying `old` there when an older version has written it since the last time.
    pub(super) fn window_state_path(&self, old: &Path) -> Result<PathBuf, StoreError> {
        let new = self.app.window_state_json();
        let _lock = self.lock()?;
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
}

/// The lock older versions take in `dir`, making the folder; `None` when it cannot be used (nothing is copied then).
fn old_lock(dir: &Path, name: &str) -> Option<FileLock> {
    create_private_dir(dir).ok()?;
    FileLock::acquire(&dir.join(name)).ok()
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

/// Whether `a` was written after `b`
fn newer(a: &Path, b: &Path) -> bool {
    let modified = |path: &Path| fs::metadata(path).and_then(|m| m.modified()).ok();
    modified(a) > modified(b)
}

/// The draft files of the old folder (`<64 hex digits>.json`)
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
            && name
                .strip_suffix(".json")
                .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            names.push(name.to_owned());
        }
    }
    Ok(names)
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
