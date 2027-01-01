//! IPC bridge for the shared client config and draft files.
//!
//! Filesystem I/O is blocking and is always run on Tauri's blocking pool. This module accepts
//! logical keys only; callers cannot provide arbitrary filesystem paths.

use serde::{Deserialize, Deserializer, Serialize, de};
use serde_json::Value as JsonValue;

use disnans_client_core::{
    DraftKey, DraftPlace, LocalStore, ServerUrl, StoreError, StoredValue, Surface,
};

#[cfg(target_os = "android")]
static APP_DATA_ROOT: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

/// Android の起動時に、アプリのデータの場所を渡す（HOME が無いので、既定の場所は使えない）
#[cfg(target_os = "android")]
pub fn use_app_data_root(root: std::path::PathBuf) {
    let _ = APP_DATA_ROOT.set(root);
}

/// 共有の設定と下書きを開く（`~/.3pino-works/disnans/`。Android は `filesDir/3pino-works/disnans/`）。
/// 初回は以前の場所から写す。写せないときは、以前の場所を使う
fn open_store() -> Result<LocalStore, StoreError> {
    #[cfg(target_os = "android")]
    let store = match APP_DATA_ROOT.get() {
        Some(root) => LocalStore::open_android(root),
        None => LocalStore::open_default(),
    }?;
    #[cfg(not(target_os = "android"))]
    let store = LocalStore::open_default()?;
    if let Some(notice) = store.notice() {
        eprintln!("disnans: {notice}");
    }
    Ok(store)
}

/// tauri-plugin-window-state の既定のファイル（統一フォルダより前の場所）
#[cfg(desktop)]
fn old_window_state(identifier: &str) -> Option<std::path::PathBuf> {
    Some(
        dirs::config_dir()?
            .join(identifier)
            .join(".window-state.json"),
    )
}

/// 以前の版が古い場所に残したものを削除する（条件は `app_paths::old`）。起動のたびに 1 回、画面を止めないように呼ぶ。
/// 記録することがある場合は、診断ログの 1 行を返す
#[cfg(any(windows, target_os = "linux", target_os = "android"))]
pub fn remove_old_files(identifier: &str) -> Option<String> {
    #[cfg(desktop)]
    let window_state = old_window_state(identifier);
    #[cfg(not(desktop))]
    let window_state: Option<std::path::PathBuf> = {
        let _ = identifier;
        None
    };
    open_store()
        .ok()?
        .remove_old_at_start(window_state.as_deref())
}

/// ウィンドウの状態の保存先（`local/window-state.json`。旧ファイルが新しく書かれていれば写す）。
/// `None` はプラグインの既定の場所のまま。プラグインを組み込む前（起動の最初）に呼ぶ
#[cfg(desktop)]
pub fn window_state_path(identifier: &str) -> Option<std::path::PathBuf> {
    let old = old_window_state(identifier)?;
    let path = open_store()
        .and_then(|store| store.window_state_path(&old))
        .map_err(|e| eprintln!("disnans: the window state stays in the old folder: {e}"))
        .ok()
        .flatten()?;
    // プラグインには文字列で渡す
    path.to_str().is_some().then_some(path)
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum StorageKey {
    Draft {
        server_url: String,
        user_id: String,
        place: String,
    },
}

impl StorageKey {
    fn validate(self) -> Result<DraftKey, String> {
        let Self::Draft {
            server_url,
            user_id,
            place,
        } = self;
        let server = ServerUrl::parse(&server_url).map_err(|e| e.to_string())?;
        validate_identifier(&user_id, "userId")?;
        // Only "main" (drafts of the removed threads are not read)
        if place != "main" {
            return Err("place must be 'main'".into());
        }
        Ok(DraftKey {
            server,
            user_id,
            place: DraftPlace::Main,
        })
    }
}

fn validate_identifier(value: &str, field: &str) -> Result<(), String> {
    if !value.is_empty() && value.len() <= 256 && !value.chars().any(char::is_control) {
        Ok(())
    } else {
        Err(format!(
            "{field} must be a non-empty identifier of at most 256 bytes"
        ))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", content = "value", rename_all = "lowercase")]
pub enum StorageState {
    Missing,
    Value(String),
    Cleared,
}

impl From<StoredValue<String>> for StorageState {
    fn from(value: StoredValue<String>) -> Self {
        match value {
            StoredValue::Missing => Self::Missing,
            StoredValue::Value(value) => Self::Value(value),
            StoredValue::Cleared => Self::Cleared,
        }
    }
}

/// Import args are nested so serde can distinguish a missing value field from explicit JSON null.
#[derive(Debug, Default)]
pub enum ImportValue {
    #[default]
    Missing,
    Cleared,
    Value(String),
}
impl<'de> Deserialize<'de> for ImportValue {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        match JsonValue::deserialize(deserializer)? {
            JsonValue::Null => Ok(Self::Cleared),
            JsonValue::String(value) => Ok(Self::Value(value)),
            _ => Err(de::Error::custom("value must be a string or null")),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportArgs {
    pub key: StorageKey,
    #[serde(default)]
    pub value: ImportValue,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WriteArgs {
    pub key: StorageKey,
    /// Required: string saves; null explicitly clears. Omitted/undefined is an IPC argument error.
    pub value: JsonValue,
}

/// このデバイス（Tauri の surface）のデバイス ID。無ければ ULID を作って保存する。
#[tauri::command]
pub async fn client_device_id() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = open_store().map_err(store_error)?;
        store.device_id(Surface::Tauri).map_err(store_error)
    })
    .await
    .map_err(|e| format!("storage task failed: {e}"))?
}

/// このデバイスの名前（`local/device.json`）: Pinohub から最後に聞いた名前。聞いていなければ、以前の版で付けた名前。
pub(crate) fn saved_device_name() -> Option<String> {
    open_store().ok()?.device_name(None).ok()?
}

pub(crate) fn keep_device_name(name: &str) {
    let kept = open_store().and_then(|store| store.set_device_name(Some(name)));
    if let Err(e) = kept {
        eprintln!("disnans: could not save the device name: {e}");
    }
}

#[tauri::command]
pub async fn client_storage_read(key: StorageKey) -> Result<StorageState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let key = key.validate()?;
        let store = open_store().map_err(store_error)?;
        read_state(&store, &key)
    })
    .await
    .map_err(|e| format!("storage task failed: {e}"))?
}

/// Missing `value` is a no-op; null imports a tombstone; string imports only if no shared
/// draft (including an existing tombstone) is present. Returns authoritative state.
#[tauri::command]
pub async fn client_storage_import(args: ImportArgs) -> Result<StorageState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let key = args.key.validate()?;
        let store = open_store().map_err(store_error)?;
        let value = match args.value {
            ImportValue::Missing => return read_state(&store, &key),
            ImportValue::Value(value) => value,
            // Empty legacy draft content is a core-supported tombstone import.
            ImportValue::Cleared => String::new(),
        };
        store
            .import_draft_if_missing(&key, &value)
            .map_err(store_error)?;
        read_state(&store, &key)
    })
    .await
    .map_err(|e| format!("storage task failed: {e}"))?
}

#[tauri::command]
pub async fn client_storage_write(args: WriteArgs) -> Result<StorageState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let key = args.key.validate()?;
        let store = open_store().map_err(store_error)?;
        let value = match args.value {
            JsonValue::String(value) => Some(value),
            JsonValue::Null => None,
            _ => return Err("value must be a string or null".into()),
        };
        store
            .save_draft(&key, value.as_deref())
            .map_err(store_error)?;
        read_state(&store, &key)
    })
    .await
    .map_err(|e| format!("storage task failed: {e}"))?
}

fn read_state(store: &LocalStore, key: &DraftKey) -> Result<StorageState, String> {
    let value = store.load_draft_state(key).map_err(store_error)?;
    Ok(value.into())
}

fn store_error(error: StoreError) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ULID: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

    #[test]
    fn key_dto_accepts_only_logical_known_keys() {
        let opaque: StorageKey = serde_json::from_str(
            r#"{"kind":"draft","serverUrl":"https://host/base","userId":"u1","place":"main"}"#,
        )
        .unwrap();
        assert!(opaque.validate().is_ok());
        let ulid: StorageKey = serde_json::from_str(&format!(
            r#"{{"kind":"draft","serverUrl":"https://host/base","userId":"{ULID}","place":"main"}}"#
        ))
        .unwrap();
        assert!(ulid.validate().is_ok());
        let thread: StorageKey = serde_json::from_str(
            r#"{"kind":"draft","serverUrl":"https://host/base","userId":"u1","place":"thread:m1"}"#,
        )
        .unwrap();
        assert!(thread.validate().is_err());
        assert!(
            serde_json::from_str::<StorageKey>(r#"{"kind":"file","path":"/tmp/secret"}"#).is_err()
        );
    }

    #[test]
    fn rejects_bad_server_user_and_place() {
        let bad = format!(
            r#"{{"kind":"draft","serverUrl":"https://user:pass@host","userId":"{ULID}","place":"main"}}"#
        );
        assert!(
            serde_json::from_str::<StorageKey>(&bad)
                .unwrap()
                .validate()
                .is_err()
        );
        let bad = r#"{"kind":"draft","serverUrl":"https://host","userId":"","place":"main"}"#;
        assert!(
            serde_json::from_str::<StorageKey>(bad)
                .unwrap()
                .validate()
                .is_err()
        );
        let bad = format!(
            r#"{{"kind":"draft","serverUrl":"https://host","userId":"{ULID}","place":"thread:"}}"#
        );
        assert!(
            serde_json::from_str::<StorageKey>(&bad)
                .unwrap()
                .validate()
                .is_err()
        );
        let bad = r#"{"kind":"draft","serverUrl":"https://host","userId":"u\n1","place":"main"}"#;
        assert!(
            serde_json::from_str::<StorageKey>(bad)
                .unwrap()
                .validate()
                .is_err()
        );
    }

    #[test]
    fn state_wire_shape_matches_shared_storage_adapter() {
        assert_eq!(
            serde_json::to_value(StorageState::Missing).unwrap(),
            serde_json::json!({"state":"missing"})
        );
        assert_eq!(
            serde_json::to_value(StorageState::Value("draft".into())).unwrap(),
            serde_json::json!({"state":"value","value":"draft"})
        );
        assert_eq!(
            serde_json::to_value(StorageState::Cleared).unwrap(),
            serde_json::json!({"state":"cleared"})
        );
    }

    #[test]
    fn import_value_distinguishes_absent_from_explicit_clear() {
        let args = |value: &str| {
            let key = r#""key":{"kind":"draft","serverUrl":"https://host","userId":"u1","place":"main"}"#;
            format!("{{{key}{value}}}")
        };
        let missing: ImportArgs = serde_json::from_str(&args("")).unwrap();
        assert!(matches!(missing.value, ImportValue::Missing));
        let cleared: ImportArgs = serde_json::from_str(&args(r#","value":null"#)).unwrap();
        assert!(matches!(cleared.value, ImportValue::Cleared));
        let value: ImportArgs = serde_json::from_str(&args(r#","value":"text""#)).unwrap();
        assert!(matches!(value.value, ImportValue::Value(_)));
        assert!(serde_json::from_str::<ImportArgs>(&args(r#","value":false"#)).is_err());
        assert!(serde_json::from_str::<WriteArgs>(&args("")).is_err());
    }
}
