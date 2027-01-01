//! デバイスの事実（環境の種類・OS など）と、その環境での方針（capabilities）。
//!
//! 方針は `capabilities_for` の 1 か所で決め、GUI（Tauri の WebView）と TUI・CLI（ターミナル）が同じ表を使う。

use serde::Serialize;

/// 環境の種類。JSON では `"tauri"` | `"tui"` | `"cli"`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Surface {
    /// デスクトップ・Android の Tauri（WebView の GUI）
    Tauri,
    /// `disnans tui`（ターミナルの全画面）
    Tui,
    /// 通常のコマンド（`disnans send` など）
    Cli,
}

/// デバイスの事実と方針。JSON の形は TS の InjectedPlatform と揃える（camelCase）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    pub surface: Surface,
    /// "windows" | "linux" | "android" | "ios" | "other"（他の OS は "other"）
    pub os: &'static str,
    /// デスクトップ（Tauri なら windows・linux。TUI・CLI はターミナルなので true）
    pub desktop: bool,
    /// Android の Tauri か
    pub android: bool,
    pub capabilities: Capabilities,
}

/// 環境の方針。値は TS の Capabilities と同じ名前・同じ文字列（`tui` だけ TS にはない）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    /// 共有の設定と下書き（client_storage / LocalStore）を Rust で持つ
    pub shared_storage: bool,
    /// 読取・書込・添付を Rust 経路で行う
    pub rust_api: bool,
    /// 本体の渡し方: "raw"（バイト列）・"base64"（Android の WebView）
    pub body_mode: &'static str,
    /// 通知の出し方: "android"（Pinohub 経由）・"desktop"（公式の通知）・"bell"（TUI。ターミナルのベル＋画面内表示）・"none"（CLI）
    pub notify_backend: &'static str,
    /// アップデートの経路: "desktop"・"android"・"cli"（CLI・TUI の self-update）・None（対象外）
    pub updater: Option<&'static str>,
    /// 通話の音声出力の切り替えを Kotlin（AudioManager）で行う（Android）
    pub native_audio_output: bool,
    /// 画面を切っても動く常駐（Android の前景サービス）
    pub background_service: bool,
    /// 画面共有の経路: "android"（MediaProjection）・"linux"（PipeWire）・None
    pub native_screen: Option<&'static str>,
    /// 開発用フォルダ（プラグインとテーマ）を使える（Android 以外の Tauri）
    pub dev_folder: bool,
    pub tui: bool,
}

pub fn host_os() -> &'static str {
    if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "ios") {
        "ios"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "other"
    }
}

/// デバイスの事実を組み立てる。`desktop` と `android` は呼び出し側が決める（Tauri の cfg は app 側にあるため）。
pub fn info_for(surface: Surface, os: &'static str, desktop: bool, android: bool) -> PlatformInfo {
    PlatformInfo {
        surface,
        os,
        desktop,
        android,
        capabilities: capabilities_for(surface, os, desktop, android),
    }
}

pub fn terminal_info(surface: Surface) -> PlatformInfo {
    info_for(surface, host_os(), true, false)
}

pub fn capabilities_for(surface: Surface, os: &str, desktop: bool, android: bool) -> Capabilities {
    match surface {
        Surface::Tauri => tauri_capabilities(os, desktop, android),
        Surface::Tui => terminal_capabilities(true),
        Surface::Cli => terminal_capabilities(false),
    }
}

fn tauri_capabilities(os: &str, desktop: bool, android: bool) -> Capabilities {
    let shared_storage = (desktop && matches!(os, "windows" | "linux")) || android;
    Capabilities {
        shared_storage,
        rust_api: shared_storage,
        body_mode: if android { "base64" } else { "raw" },
        notify_backend: if android { "android" } else { "desktop" },
        updater: Some(if android { "android" } else { "desktop" }),
        native_audio_output: android,
        background_service: android,
        native_screen: if android {
            Some("android")
        } else if os == "linux" {
            Some("linux")
        } else {
            None
        },
        dev_folder: !android,
        tui: false,
    }
}

fn terminal_capabilities(tui: bool) -> Capabilities {
    Capabilities {
        shared_storage: true,
        rust_api: true,
        body_mode: "raw",
        notify_backend: if tui { "bell" } else { "none" },
        updater: Some("cli"),
        native_audio_output: false,
        background_service: false,
        native_screen: None,
        dev_folder: false,
        tui,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys_of(value: &serde_json::Value) -> Vec<&str> {
        let object = value.as_object().unwrap();
        let mut keys: Vec<&str> = object.keys().map(String::as_str).collect();
        keys.sort_unstable();
        keys
    }

    #[test]
    fn json_has_exactly_the_camel_case_keys() {
        let value = serde_json::to_value(terminal_info(Surface::Tui)).unwrap();
        assert_eq!(
            keys_of(&value),
            ["android", "capabilities", "desktop", "os", "surface"]
        );
        assert_eq!(
            keys_of(&value["capabilities"]),
            [
                "backgroundService",
                "bodyMode",
                "devFolder",
                "nativeAudioOutput",
                "nativeScreen",
                "notifyBackend",
                "rustApi",
                "sharedStorage",
                "tui",
                "updater",
            ]
        );
        assert_eq!(value["surface"], "tui");
    }

    #[test]
    fn surface_names_are_the_three_documented_values() {
        assert_eq!(serde_json::to_value(Surface::Tauri).unwrap(), "tauri");
        assert_eq!(serde_json::to_value(Surface::Tui).unwrap(), "tui");
        assert_eq!(serde_json::to_value(Surface::Cli).unwrap(), "cli");
    }

    #[test]
    fn tauri_rows_match_the_previous_table() {
        let win = capabilities_for(Surface::Tauri, "windows", true, false);
        assert!(win.shared_storage && win.rust_api && win.dev_folder);
        assert_eq!((win.body_mode, win.native_screen), ("raw", None));
        assert_eq!(win.updater, Some("desktop"));
        assert!(!win.tui);

        let linux = capabilities_for(Surface::Tauri, "linux", true, false);
        assert!(linux.shared_storage && linux.rust_api);
        assert_eq!(linux.native_screen, Some("linux"));

        let other = capabilities_for(Surface::Tauri, "other", true, false);
        assert!(!other.shared_storage && !other.rust_api);
        assert!(other.dev_folder);
        assert_eq!(other.native_screen, None);

        let android = capabilities_for(Surface::Tauri, "android", false, true);
        assert!(android.rust_api && android.shared_storage && !android.dev_folder);
        assert_eq!(android.body_mode, "base64");
        assert_eq!(android.updater, Some("android"));
        assert_eq!(android.native_screen, Some("android"));
        assert!(android.native_audio_output && android.background_service);
    }

    #[test]
    fn tui_row_is_the_terminal_policy_with_bell_and_cli_updates() {
        for os in ["windows", "linux", "other"] {
            let tui = capabilities_for(Surface::Tui, os, true, false);
            assert!(tui.tui, "{os}");
            assert!(tui.shared_storage && tui.rust_api, "{os}");
            assert_eq!(tui.body_mode, "raw", "{os}");
            assert_eq!(tui.notify_backend, "bell", "{os}");
            assert_eq!(tui.updater, Some("cli"), "{os}");
            assert_eq!(tui.native_screen, None, "{os}");
            assert!(
                !tui.dev_folder && !tui.native_audio_output && !tui.background_service,
                "{os}"
            );
        }
    }

    #[test]
    fn cli_row_is_the_same_as_tui_except_no_bell_and_no_tui_flag() {
        let cli = capabilities_for(Surface::Cli, "linux", true, false);
        let tui = capabilities_for(Surface::Tui, "linux", true, false);
        assert!(!cli.tui);
        assert_eq!(cli.notify_backend, "none");
        let expected_tui = Capabilities {
            notify_backend: "bell",
            tui: true,
            ..cli.clone()
        };
        assert_eq!(expected_tui, tui);
    }

    #[test]
    fn this_host_terminal_reports_the_matching_row() {
        let info = terminal_info(Surface::Tui);
        assert_eq!(info.os, host_os());
        assert_eq!(
            info.capabilities,
            capabilities_for(Surface::Tui, host_os(), true, false)
        );
    }
}
