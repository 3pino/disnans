use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock, PoisonError},
};

use app_paths::old::{Earlier, Refused, Removed};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use crate::{ServerUrl, platform::Surface};

mod unified;
use unified::Unified;

const STORAGE_SCHEMA: u32 = 1;
/// デバイス ID の保存先（設定ディレクトリの中。surface ごとに 1 つ）
const DEVICES_FILE: &str = "devices.json";
const CONFIG_FILE: &str = "config.json";

#[derive(Debug)]
pub enum StoreError {
    Io(std::io::Error),
    Json(serde_json::Error),
    InvalidUrl(crate::UrlError),
    UnsupportedSchema(u32),
    /// 保存されたデバイス ID が、サーバーの規則（1〜64 文字の英数字とハイフン）に合わない
    InvalidDeviceId,
    /// `settings.jsonc` cannot be read or understood. It is never overwritten in that state.
    Settings {
        path: PathBuf,
        message: String,
    },
}
impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(e) => write!(f, "storage I/O error: {e}"),
            Self::Json(e) => write!(f, "storage JSON error: {e}"),
            Self::InvalidUrl(e) => write!(f, "invalid stored server URL: {e}"),
            Self::UnsupportedSchema(v) => write!(f, "unsupported storage schema version: {v}"),
            Self::InvalidDeviceId => write!(f, "stored device ID is invalid"),
            Self::Settings { path, message } => {
                write!(f, "cannot use {}: {message}", path.display())
            }
        }
    }
}
impl std::error::Error for StoreError {}
impl From<std::io::Error> for StoreError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}
impl From<serde_json::Error> for StoreError {
    fn from(e: serde_json::Error) -> Self {
        Self::Json(e)
    }
}
impl From<crate::UrlError> for StoreError {
    fn from(e: crate::UrlError) -> Self {
        Self::InvalidUrl(e)
    }
}

/// The persisted state distinguishes a missing value from an explicit clear (tombstone).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoredValue<T> {
    Missing,
    Value(T),
    Cleared,
}

/// メインチャットだけ
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DraftPlace {
    Main,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DraftKey {
    pub server: ServerUrl,
    pub user_id: String,
    pub place: DraftPlace,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ConfigFile {
    schema_version: u32,
    server_url: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct DevicesFile {
    schema_version: u32,
    /// surface（`tauri` など）→ デバイス ID
    ids: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct DraftFile {
    schema_version: u32,
    body: Option<String>,
}

/// Shared local configuration and draft storage. All methods do synchronous filesystem I/O.
///
/// The data is in the unified folder (`~/.3pino-works/disnans/`; see `storage/unified.rs`). Without it (the
/// environment overrides, or a move that did not succeed) the old folders are used as before.
pub struct LocalStore {
    /// The old folders (before the unified one)
    config_dir: PathBuf,
    data_dir: PathBuf,
    unified: Option<Unified>,
    notice: Option<String>,
    /// The home folder (on Android the app's data folder), when opened at the default locations
    home: Option<PathBuf>,
}

impl LocalStore {
    /// Open platform-default locations, honoring absolute test/embedding overrides. With an override the
    /// unified folder is not used. A move to it that does not succeed is not tried again by this process.
    pub fn open_default() -> Result<Self, StoreError> {
        let config_override = absolute_override("DISNANS_CLIENT_CONFIG_DIR")?;
        let data_override = absolute_override("DISNANS_CLIENT_DATA_DIR")?;
        let mut notice = None;
        if config_override.is_none() && data_override.is_none() {
            let (config_dir, data_dir) = platform_defaults()?;
            match app_paths::WorksHome::resolve().and_then(|home| home.app(unified::APP_ID)) {
                Ok(app) => {
                    hold_in_use(&app);
                    let mut store = Self::open_once_a_run(config_dir, data_dir, app.root())?;
                    store.home = home_folder();
                    return Ok(store);
                }
                Err(e) => notice = Some(format!("the old folders stay in use: {e}")),
            }
        }
        let defaults = if config_override.is_none() || data_override.is_none() {
            Some(platform_defaults()?)
        } else {
            None
        };
        let (default_config, default_data) = defaults.unwrap_or_default();
        let config_dir = config_override.unwrap_or(default_config);
        let data_dir = data_override.unwrap_or(default_data);
        let mut store = Self::open_at_paths(config_dir, data_dir)?;
        store.notice = notice;
        Ok(store)
    }

    /// Marks that this process uses the unified folder, until it ends, so that a later version does not move the
    /// folder meanwhile ([`app_paths::layout::hold`]). [`Self::open_default`] does it; a program which keeps a path
    /// of the folder before that calls this at its start.
    pub fn hold_default_folder() {
        if let Some(app) = default_folder() {
            hold_in_use(&app);
        }
    }

    /// Moves what Disnans manages into `app/` of the unified folder ([`app_paths::layout::move_into_app`]), when no
    /// other process uses it, and then does [`Self::hold_default_folder`]. For the start of the app, before the store
    /// is opened and before any path of the folder is kept. `drafts/` stays at the top. What cannot be moved is used
    /// where it is, and a later start tries again: then this returns a line for the log.
    pub fn move_default_folder_into_app() -> Option<String> {
        let app = default_folder()?;
        // Older versions of the command line (a TUI left running) do not hold the folder and keep its paths
        let stop = || app_paths::layout::alone_without(&["disnans"]);
        let line = match app_paths::layout::move_into_app(&app, &[], stop) {
            Ok(done) if done.left.is_empty() => None,
            Ok(done) => Some(format!("not moved into app/: {:?}", done.left)),
            Err(e) => Some(format!("not moved into app/: {e}")),
        };
        hold_in_use(&app);
        line
    }

    /// Open the unified folder `unified_dir` (absolute), moving what is in the old `config_dir` / `data_dir` there
    /// the first time. When that does not succeed, the old folders are used (see [`Self::notice`]). The failure is not
    /// remembered: the next call tries again, unlike with [`Self::open_default`] and [`Self::open_android`].
    pub fn open_in(
        config_dir: impl Into<PathBuf>,
        data_dir: impl Into<PathBuf>,
        unified_dir: impl Into<PathBuf>,
    ) -> Result<Self, StoreError> {
        let (config_dir, data_dir) = (config_dir.into(), data_dir.into());
        Self::open_remembering(
            config_dir,
            data_dir,
            unified_dir.into(),
            &mut BTreeMap::new(),
        )
    }

    /// [`Self::open_in`] for a running process: after a move that did not succeed, every later read and write goes
    /// to the old folders too. Without this, each call (each key typed into a draft) would try the move again.
    fn open_once_a_run(
        config_dir: PathBuf,
        data_dir: PathBuf,
        unified_dir: &Path,
    ) -> Result<Self, StoreError> {
        static FAILED: Mutex<BTreeMap<PathBuf, String>> = Mutex::new(BTreeMap::new());
        // Held while trying, so that calls made at the same time do not each try
        let mut failed = FAILED.lock().unwrap_or_else(PoisonError::into_inner);
        // Whether the move was recorded before this run: asked before the first open, which may move
        static EARLIER: Mutex<BTreeMap<PathBuf, Earlier>> = Mutex::new(BTreeMap::new());
        let earlier = app_paths::AppPaths::from_root(unified_dir.to_path_buf())
            .ok()
            .map(|app| {
                let mut seen = EARLIER.lock().unwrap_or_else(PoisonError::into_inner);
                *seen
                    .entry(unified_dir.to_path_buf())
                    .or_insert_with(|| unified::earlier_move(&app))
            });
        let mut store =
            Self::open_remembering(config_dir, data_dir, unified_dir.to_path_buf(), &mut failed)?;
        if let (Some(unified), Some(earlier)) = (&mut store.unified, earlier) {
            unified.earlier = earlier;
        }
        Ok(store)
    }

    /// `failed` holds why a unified folder could not be used: it is not tried again, and a new failure is added.
    fn open_remembering(
        config_dir: PathBuf,
        data_dir: PathBuf,
        unified_dir: PathBuf,
        failed: &mut BTreeMap<PathBuf, String>,
    ) -> Result<Self, StoreError> {
        let notice = match failed.get(&unified_dir) {
            Some(notice) => notice.clone(),
            None => match Unified::open(unified_dir.clone(), &config_dir, &data_dir) {
                Ok((unified, notice)) => {
                    return Ok(Self {
                        config_dir,
                        data_dir,
                        unified: Some(unified),
                        notice,
                        home: None,
                    });
                }
                Err(e) => {
                    // Retired old folders hold nothing: falling back to them would make a second device
                    let retired = app_paths::AppPaths::from_root(unified_dir.clone())
                        .is_ok_and(|app| app_paths::old::retired(&app));
                    if retired {
                        return Err(e);
                    }
                    let notice = format!("the old folders stay in use: {e}");
                    failed.insert(unified_dir, notice.clone());
                    notice
                }
            },
        };
        let mut store = Self::open_at_paths(config_dir, data_dir)?;
        store.notice = Some(notice);
        Ok(store)
    }

    /// Android: `data_dir` is the app's data directory (`dataDir`, not `filesDir`). The old folders were in it; the
    /// unified folder is `filesDir/3pino-works/disnans/`.
    pub fn open_android(data_dir: &Path) -> Result<Self, StoreError> {
        let app = app_paths::WorksHome::from_android_files_dir(data_dir.join("files"))
            .and_then(|home| home.app(unified::APP_ID))
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e.to_string()))?;
        let mut store =
            Self::open_once_a_run(data_dir.join("config"), data_dir.join("data"), app.root())?;
        store.home = Some(data_dir.to_path_buf());
        Ok(store)
    }

    /// Removes what the versions before left in the old folders, after taking over what they changed there
    /// ([`app_paths::old`] says when a file goes). Nothing while the old folders are in use. `home`: the user's home
    /// folder, on Android the app's data folder. `window_state`: the window's file in its old place. `env`: the
    /// process's variables.
    pub fn remove_old(
        &self,
        home: &Path,
        window_state: Option<&Path>,
        env: &dyn Fn(&str) -> Option<OsString>,
    ) -> Result<Removed, Refused> {
        match &self.unified {
            Some(unified) => unified.remove_old(home, window_state, env),
            None => Ok(Removed::default()),
        }
    }

    /// [`Self::remove_old`] for the start of the app, on a store opened at the default locations. Returns a line for
    /// the log when there is something to tell.
    pub fn remove_old_at_start(&self, window_state: Option<&Path>) -> Option<String> {
        let home = self.home.as_deref()?;
        match self.remove_old(home, window_state, &app_paths::old::process_env) {
            Ok(done) if done.removed == 0 && done.failed.is_empty() => None,
            Ok(done) => Some(format!(
                "old files: removed {}, failed {}",
                done.removed,
                done.failed.len()
            )),
            Err(Refused::Replaced | Refused::NotMoved) => None,
            Err(e) => Some(format!("old files not removed: {e:?}")),
        }
    }

    /// Something worth telling in a log about how the store was opened (in English).
    pub fn notice(&self) -> Option<&str> {
        self.notice.as_deref()
    }

    /// `logs/` of the unified folder; `None` when the old folders are in use.
    pub fn logs_dir(&self) -> Option<PathBuf> {
        self.unified.as_ref().map(Unified::logs_dir)
    }

    /// The window state file of the unified folder, after taking over `old` when an older version wrote it.
    /// `None` when the old folders are in use.
    pub fn window_state_path(&self, old: &Path) -> Result<Option<PathBuf>, StoreError> {
        self.unified
            .as_ref()
            .map(|unified| unified.window_state_path(old))
            .transpose()
    }

    /// Open isolated paths (primarily for tests and embedding applications).
    pub fn open_at(root: impl AsRef<Path>) -> Result<Self, StoreError> {
        Self::open_at_paths(root.as_ref().join("config"), root.as_ref().join("data"))
    }

    fn open_at_paths(config_dir: PathBuf, data_dir: PathBuf) -> Result<Self, StoreError> {
        create_private_dir(&config_dir)?;
        create_private_dir(&data_dir)?;
        create_private_dir(&data_dir.join("drafts"))?;
        Ok(Self {
            config_dir,
            data_dir,
            unified: None,
            notice: None,
            home: None,
        })
    }

    /// Current value; both missing and explicitly cleared return `None`.
    pub fn server_url(&self) -> Result<Option<String>, StoreError> {
        match self.server_setting()? {
            StoredValue::Value(value) => Ok(Some(value)),
            StoredValue::Missing | StoredValue::Cleared => Ok(None),
        }
    }

    /// Read the stored state without collapsing missing and explicitly cleared.
    pub fn server_setting(&self) -> Result<StoredValue<String>, StoreError> {
        if let Some(unified) = &self.unified {
            return unified.server_setting();
        }
        let _lock = FileLock::acquire(&self.config_dir.join("config.lock"))?;
        let Some(config) = self.read_config()? else {
            return Ok(StoredValue::Missing);
        };
        Ok(match config.server_url {
            Some(value) => StoredValue::Value(value),
            None => StoredValue::Cleared,
        })
    }

    /// Load a draft while preserving the distinction between no record and an explicit clear.
    pub fn load_draft_state(&self, key: &DraftKey) -> Result<StoredValue<String>, StoreError> {
        if let Some(unified) = &self.unified {
            return unified.load_draft_state(&draft_file_name(key));
        }
        let path = self.draft_path(key);
        let _lock = FileLock::acquire(&path.with_extension("lock"))?;
        let Some(record) = read_draft_file(&path)? else {
            return Ok(StoredValue::Missing);
        };
        Ok(match record.body {
            Some(body) => StoredValue::Value(body),
            None => StoredValue::Cleared,
        })
    }

    /// Convenience view that returns `None` for a missing draft or a tombstone.
    pub fn load_draft(&self, key: &DraftKey) -> Result<Option<String>, StoreError> {
        match self.load_draft_state(key)? {
            StoredValue::Value(body) => Ok(Some(body)),
            StoredValue::Missing | StoredValue::Cleared => Ok(None),
        }
    }

    /// Save content or an explicit clear (tombstone). Whitespace-only content is a clear.
    pub fn save_draft(&self, key: &DraftKey, body: Option<&str>) -> Result<(), StoreError> {
        if let Some(unified) = &self.unified {
            return unified.save_draft(&draft_file_name(key), body);
        }
        let path = self.draft_path(key);
        let _lock = FileLock::acquire(&path.with_extension("lock"))?;
        // Do not silently replace corrupt or future-version data.
        let _ = read_draft_file(&path)?;
        write_draft_file(
            &path,
            body.filter(|s| !s.trim().is_empty()).map(str::to_owned),
        )
    }

    /// Import legacy draft content only when no shared record exists. Empty/whitespace legacy
    /// content is stored as a tombstone so it cannot later be resurrected from localStorage.
    pub fn import_draft_if_missing(&self, key: &DraftKey, body: &str) -> Result<bool, StoreError> {
        if let Some(unified) = &self.unified {
            return unified.import_draft(&draft_file_name(key), body);
        }
        let path = self.draft_path(key);
        let _lock = FileLock::acquire(&path.with_extension("lock"))?;
        if read_draft_file(&path)?.is_some() {
            return Ok(false);
        }
        write_draft_file(&path, (!body.trim().is_empty()).then(|| body.to_owned()))?;
        Ok(true)
    }

    /// このデバイスの、surface ごとのデバイス ID。無ければ ULID を作って保存し、それを返す。
    /// 壊れたファイルや不正な ID は直さずエラーにする（黙って別の ID に替えない）。
    pub fn device_id(&self, surface: Surface) -> Result<String, StoreError> {
        if let Some(unified) = &self.unified {
            return unified.device_id(surface_name(surface));
        }
        let path = self.config_dir.join(DEVICES_FILE);
        let _lock = FileLock::acquire(&self.config_dir.join("devices.lock"))?;
        let mut file = read_devices_file(&path)?.unwrap_or_else(|| DevicesFile {
            schema_version: STORAGE_SCHEMA,
            ids: BTreeMap::new(),
        });
        let name = surface_name(surface);
        if let Some(id) = file.ids.get(name) {
            return Ok(id.clone());
        }
        let id = new_device_id();
        file.ids.insert(name.to_owned(), id.clone());
        atomic_replace(&path, &serde_json::to_vec(&file)?)?;
        Ok(id)
    }

    /// このデバイスの surface のデバイス ID。まだ作られていなければ `None`（作らない）。
    pub fn existing_device_id(&self, surface: Surface) -> Result<Option<String>, StoreError> {
        if let Some(unified) = &self.unified {
            return unified.existing_device_id(surface_name(surface));
        }
        let path = self.config_dir.join(DEVICES_FILE);
        Ok(read_devices_file(&path)?.and_then(|f| f.ids.get(surface_name(surface)).cloned()))
    }

    /// The GUI's device name (`None` is the OS name). `webview` is the copy the WebView keeps, which older
    /// versions change: `Some("")` is a name that was cleared there, `None` that the WebView holds nothing yet.
    /// Returns the name to use and to put back into the WebView.
    pub fn device_name(&self, webview: Option<&str>) -> Result<Option<String>, StoreError> {
        match &self.unified {
            Some(unified) => unified.device_name(webview),
            None => Ok(webview.and_then(device_name_value)),
        }
    }

    /// Keep the name the user gave this device (empty or `None` is the OS name).
    pub fn set_device_name(&self, name: Option<&str>) -> Result<(), StoreError> {
        match &self.unified {
            Some(unified) => unified.set_device_name(name.and_then(device_name_value)),
            None => Ok(()),
        }
    }

    fn read_config(&self) -> Result<Option<ConfigFile>, StoreError> {
        read_config_file(&self.config_dir.join(CONFIG_FILE))
    }

    fn draft_path(&self, key: &DraftKey) -> PathBuf {
        self.data_dir.join("drafts").join(draft_file_name(key))
    }
}

/// `<sha256 of server, user and place>.json`
fn draft_file_name(key: &DraftKey) -> String {
    let mut hasher = Sha256::new();
    hash_part(&mut hasher, key.server.as_str().as_bytes());
    hash_part(&mut hasher, key.user_id.as_bytes());
    match &key.place {
        DraftPlace::Main => hash_part(&mut hasher, b"main"),
    }
    let name = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    format!("{name}.json")
}

fn device_name_value(name: &str) -> Option<String> {
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

fn new_device_id() -> String {
    ulid::Ulid::new().to_string()
}

fn read_config_file(path: &Path) -> Result<Option<ConfigFile>, StoreError> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let config: ConfigFile = serde_json::from_slice(&bytes)?;
    check_schema(config.schema_version)?;
    if let Some(url) = &config.server_url {
        // Also reject stale/malformed values rather than passing them to reqwest.
        ServerUrl::parse(url)?;
    }
    Ok(Some(config))
}

fn check_schema(version: u32) -> Result<(), StoreError> {
    if version == STORAGE_SCHEMA {
        Ok(())
    } else {
        Err(StoreError::UnsupportedSchema(version))
    }
}

/// デバイス ID の形（サーバーの `check_device_id` と同じ）: 1〜64 文字の英数字とハイフン
pub fn is_valid_device_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn surface_name(surface: Surface) -> &'static str {
    match surface {
        Surface::Tauri => "tauri",
        Surface::Tui => "tui",
        Surface::Cli => "cli",
    }
}

fn read_devices_file(path: &Path) -> Result<Option<DevicesFile>, StoreError> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let file: DevicesFile = serde_json::from_slice(&bytes)?;
    check_schema(file.schema_version)?;
    if file.ids.values().any(|id| !is_valid_device_id(id)) {
        return Err(StoreError::InvalidDeviceId);
    }
    Ok(Some(file))
}

fn read_draft_file(path: &Path) -> Result<Option<DraftFile>, StoreError> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let record: DraftFile = serde_json::from_slice(&bytes)?;
    check_schema(record.schema_version)?;
    Ok(Some(record))
}

fn write_draft_file(path: &Path, body: Option<String>) -> Result<(), StoreError> {
    let bytes = serde_json::to_vec(&DraftFile {
        schema_version: STORAGE_SCHEMA,
        body,
    })?;
    atomic_replace(path, &bytes)?;
    Ok(())
}

fn hash_part(hasher: &mut Sha256, bytes: &[u8]) {
    hasher.update((bytes.len() as u64).to_be_bytes());
    hasher.update(bytes);
}

/// Create missing directory components privately without changing permissions on existing dirs.
fn create_private_dir(path: &Path) -> Result<(), StoreError> {
    if path.is_dir() {
        return Ok(());
    }
    if path.exists() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "storage path is not a directory",
        )
        .into());
    }
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        create_private_dir(parent)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        match fs::DirBuilder::new().mode(0o700).create(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && path.is_dir() => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
    #[cfg(not(unix))]
    {
        match fs::create_dir(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && path.is_dir() => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}

fn atomic_replace(path: &Path, bytes: &[u8]) -> Result<(), StoreError> {
    let parent = path
        .parent()
        .expect("storage files have parent directories");
    let mut temp = NamedTempFile::new_in(parent)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    // tempfile's persist implementation handles replacement of an existing destination on Windows.
    temp.persist(path).map_err(|e| StoreError::Io(e.error))?;
    sync_parent(path)?;
    Ok(())
}

#[cfg(unix)]
fn sync_parent(path: &Path) -> Result<(), StoreError> {
    if let Some(parent) = path.parent() {
        File::open(parent)?.sync_all()?;
    }
    Ok(())
}
#[cfg(not(unix))]
fn sync_parent(_: &Path) -> Result<(), StoreError> {
    Ok(())
}

/// `File::lock` is an OS advisory lock (released automatically when the file is dropped).
struct FileLock {
    _file: File,
}
impl FileLock {
    fn acquire(path: &Path) -> Result<Self, StoreError> {
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
        }
        file.lock()?;
        Ok(Self { _file: file })
    }
}

/// The unified folder which [`LocalStore::open_default`] uses; `None` with a folder override or without a home
/// folder.
fn default_folder() -> Option<app_paths::AppPaths> {
    let overridden = ["DISNANS_CLIENT_CONFIG_DIR", "DISNANS_CLIENT_DATA_DIR"]
        .iter()
        .any(|name| std::env::var_os(name).is_some());
    if overridden {
        return None;
    }
    app_paths::WorksHome::resolve()
        .and_then(|home| home.app(unified::APP_ID))
        .ok()
}

/// [`app_paths::layout::hold`], once and for as long as the process runs. A failure is not tried again: it only means
/// that a later version may move the folder while this one runs.
fn hold_in_use(app: &app_paths::AppPaths) {
    static HELD: OnceLock<Option<app_paths::layout::InUse>> = OnceLock::new();
    HELD.get_or_init(|| app_paths::layout::hold(app).ok());
}

fn absolute_override(name: &str) -> Result<Option<PathBuf>, StoreError> {
    let Some(value) = std::env::var_os(name) else {
        return Ok(None);
    };
    let path = PathBuf::from(value);
    if !path.is_absolute() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!("{name} must be an absolute path"),
        )
        .into());
    }
    Ok(Some(path))
}

fn platform_defaults() -> Result<(PathBuf, PathBuf), StoreError> {
    #[cfg(target_os = "windows")]
    {
        let appdata = absolute_environment_path("APPDATA");
        let local = absolute_environment_path("LOCALAPPDATA");
        let profile = absolute_environment_path("USERPROFILE");
        let config_base = appdata.or_else(|| profile.as_ref().map(|p| p.join("AppData/Roaming")));
        let data_base = local.or_else(|| profile.as_ref().map(|p| p.join("AppData/Local")));
        let config = config_base.ok_or_else(|| missing_home_error("APPDATA/USERPROFILE"))?;
        let data = data_base.ok_or_else(|| missing_home_error("LOCALAPPDATA/USERPROFILE"))?;
        Ok((config.join("disnans"), data.join("disnans")))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let home = absolute_environment_path("HOME");
        let config = absolute_environment_path("XDG_CONFIG_HOME")
            .or_else(|| home.as_ref().map(|p| p.join(".config")))
            .ok_or_else(|| missing_home_error("XDG_CONFIG_HOME/HOME"))?;
        let data = absolute_environment_path("XDG_DATA_HOME")
            .or_else(|| home.as_ref().map(|p| p.join(".local/share")))
            .ok_or_else(|| missing_home_error("XDG_DATA_HOME/HOME"))?;
        Ok((config.join("disnans"), data.join("disnans")))
    }
}

fn home_folder() -> Option<PathBuf> {
    absolute_environment_path(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
}

fn absolute_environment_path(name: &str) -> Option<PathBuf> {
    let path = PathBuf::from(std::env::var_os(name)?);
    path.is_absolute().then_some(path)
}

fn missing_home_error(name: &str) -> StoreError {
    StoreError::Io(std::io::Error::new(
        std::io::ErrorKind::NotFound,
        format!("no absolute {name} directory is available"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(server: &str, user: &str, place: DraftPlace) -> DraftKey {
        DraftKey {
            server: ServerUrl::parse(server).unwrap(),
            user_id: user.into(),
            place,
        }
    }

    #[test]
    fn the_saved_address_is_missing_set_or_cleared() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalStore::open_at(dir.path()).unwrap();
        assert_eq!(store.server_setting().unwrap(), StoredValue::Missing);
        // As earlier versions saved it
        let path = dir.path().join("config/config.json");
        fs::write(
            &path,
            r#"{"schema_version":1,"server_url":"http://homeserver:8080"}"#,
        )
        .unwrap();
        assert_eq!(
            store.server_url().unwrap().as_deref(),
            Some("http://homeserver:8080")
        );
        fs::write(&path, r#"{"schema_version":1,"server_url":null}"#).unwrap();
        assert_eq!(store.server_setting().unwrap(), StoredValue::Cleared);
    }

    #[test]
    fn equivalent_canonical_server_urls_share_the_same_draft() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalStore::open_at(dir.path()).unwrap();
        let input = DraftKey {
            server: ServerUrl::parse("HTTPS://Bücher.Example:443/Base Path/").unwrap(),
            user_id: "u1".into(),
            place: DraftPlace::Main,
        };
        let canonical = DraftKey {
            server: ServerUrl::parse("https://xn--bcher-kva.example/Base%20Path").unwrap(),
            user_id: "u1".into(),
            place: DraftPlace::Main,
        };
        store.save_draft(&input, Some("same server")).unwrap();
        assert_eq!(
            store.load_draft(&canonical).unwrap().as_deref(),
            Some("same server")
        );
    }

    #[test]
    fn malformed_config_is_an_error_and_is_preserved() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalStore::open_at(dir.path()).unwrap();
        let path = dir.path().join("config/config.json");
        fs::write(&path, b"{broken").unwrap();
        assert!(store.server_url().is_err());
        assert_eq!(fs::read(path).unwrap(), b"{broken");
    }

    #[test]
    fn drafts_are_separated_and_clear_is_not_resurrected() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalStore::open_at(dir.path()).unwrap();
        let a = key("server-a", "user", DraftPlace::Main);
        let b = key("server-b", "user", DraftPlace::Main);
        let c = key("server-a", "other-user", DraftPlace::Main);
        store.save_draft(&a, Some("hello")).unwrap();
        assert_eq!(store.load_draft(&a).unwrap().as_deref(), Some("hello"));
        for other in [&b, &c] {
            assert_eq!(store.load_draft(other).unwrap(), None);
        }
        store.save_draft(&a, None).unwrap();
        assert_eq!(store.load_draft_state(&a).unwrap(), StoredValue::Cleared);
        assert!(
            !store
                .import_draft_if_missing(&a, "legacy stale text")
                .unwrap()
        );
    }

    #[test]
    fn imports_draft_only_if_absent_and_blank_import_is_tombstone() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalStore::open_at(dir.path()).unwrap();
        let k = key("server", "user", DraftPlace::Main);
        assert!(store.import_draft_if_missing(&k, "legacy").unwrap());
        assert!(!store.import_draft_if_missing(&k, "newer legacy").unwrap());
        assert_eq!(store.load_draft(&k).unwrap().as_deref(), Some("legacy"));
        let blank = key("server", "user2", DraftPlace::Main);
        assert!(store.import_draft_if_missing(&blank, " \n").unwrap());
        assert_eq!(
            store.load_draft_state(&blank).unwrap(),
            StoredValue::Cleared
        );
    }

    #[test]
    fn unknown_schema_is_an_error_and_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalStore::open_at(dir.path()).unwrap();
        let path = dir.path().join("config/config.json");
        let data = br#"{"schema_version":999,"server_url":null}"#;
        fs::write(&path, data).unwrap();
        assert!(store.server_url().is_err());
        assert_eq!(fs::read(path).unwrap(), data);
    }

    #[test]
    fn corrupt_draft_is_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalStore::open_at(dir.path()).unwrap();
        let draft_key = key("localhost:8080", "user", DraftPlace::Main);
        let path = store.draft_path(&draft_key);
        fs::write(&path, b"{broken").unwrap();
        assert!(store.load_draft(&draft_key).is_err());
        assert!(store.save_draft(&draft_key, Some("replacement")).is_err());
        assert_eq!(fs::read(path).unwrap(), b"{broken");
    }
}
