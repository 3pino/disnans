//! デスクトップの診断ログのファイル（`~/.3pino-works/disnans/logs/diag/`）。行は画面（`lib/diagLog.ts`）が作る。
//! Android はネイティブ（`DiagLog.kt`）が同じ形で書く。`diag.log` が上限を超えたら `diag.1.log` に回す（1 世代）。

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri_kit::app_paths;

const CURRENT: &str = "diag.log";
const PREVIOUS: &str = "diag.1.log";
const MAX_BYTES: u64 = 512 * 1024;

static LOCK: Mutex<()> = Mutex::new(());

fn append_to(dir: &Path, lines: &[String]) -> io::Result<()> {
    app_paths::fs::ensure_dir(dir)?;
    let current = dir.join(CURRENT);
    if fs::metadata(&current).is_ok_and(|m| m.len() > MAX_BYTES) {
        fs::rename(&current, dir.join(PREVIOUS))?;
    }
    let text: String = lines.iter().map(|line| format!("{line}\n")).collect();
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(current)?
        .write_all(text.as_bytes())
}

/// 古い順の全文（前の世代 → いまの世代）
fn read_from(dir: &Path) -> io::Result<String> {
    let mut text = String::new();
    for name in [PREVIOUS, CURRENT] {
        match fs::read(dir.join(name)) {
            Ok(bytes) => text.push_str(&String::from_utf8_lossy(&bytes)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(text)
}

fn clear_in(dir: &Path) -> io::Result<()> {
    for name in [PREVIOUS, CURRENT] {
        match fs::remove_file(dir.join(name)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    }
    Ok(())
}

/// ログのフォルダで `work` を動かす。以前の場所を使っている間（`None`）は、画面が localStorage に残す
async fn in_log_dir<T: Send + 'static>(
    work: impl FnOnce(PathBuf) -> io::Result<T> + Send + 'static,
) -> Result<Option<T>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(logs) = crate::client_storage::logs_dir() else {
            return Ok(None);
        };
        let _lock = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        work(logs.join("diag"))
            .map(Some)
            .map_err(|e| format!("diagnostic log failed: {e}"))
    })
    .await
    .map_err(|e| format!("diagnostic log task failed: {e}"))?
}

/// false ならファイルに残せない（画面が持つ）
#[tauri::command]
pub async fn diag_log_append(lines: Vec<String>) -> Result<bool, String> {
    Ok(in_log_dir(move |dir| append_to(&dir, &lines))
        .await?
        .is_some())
}

#[tauri::command]
pub async fn diag_log_read() -> Result<Option<String>, String> {
    in_log_dir(|dir| read_from(&dir)).await
}

#[tauri::command]
pub async fn diag_log_clear() -> Result<bool, String> {
    Ok(in_log_dir(|dir| clear_in(&dir)).await?.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appends_rotates_once_and_clears() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("logs").join("diag");
        assert_eq!(read_from(&dir).unwrap(), "");

        append_to(&dir, &["first".into(), "second".into()]).unwrap();
        append_to(&dir, &["third".into()]).unwrap();
        assert_eq!(read_from(&dir).unwrap(), "first\nsecond\nthird\n");

        let long = "x".repeat(MAX_BYTES as usize);
        append_to(&dir, std::slice::from_ref(&long)).unwrap();
        append_to(&dir, &["after".into()]).unwrap();
        assert_eq!(fs::read_to_string(dir.join(CURRENT)).unwrap(), "after\n");
        let all = read_from(&dir).unwrap();
        assert!(all.starts_with("first\n") && all.ends_with("\nafter\n"));

        // 次の世代に回すと、いちばん古いものは消える
        append_to(&dir, std::slice::from_ref(&long)).unwrap();
        append_to(&dir, &["newest".into()]).unwrap();
        assert!(!read_from(&dir).unwrap().contains("first"));

        clear_in(&dir).unwrap();
        assert_eq!(read_from(&dir).unwrap(), "");
    }
}
