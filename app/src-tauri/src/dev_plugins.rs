//! 開発用フォルダのプラグイン・テーマ（PC 版だけ）。走査と読み込みは client-core の `dev_plugins`（CLI と共通）。

use disnans_client_core::dev_plugins::{self, DevPluginFiles, DevPluginStat};

#[tauri::command]
pub fn dev_plugins_scan(dir: String) -> Result<Vec<DevPluginStat>, String> {
    dev_plugins::scan(&dir)
}

#[tauri::command]
pub fn dev_plugin_read(dir: String, folder: String) -> Result<DevPluginFiles, String> {
    dev_plugins::read_folder(&dir, &folder)
}
