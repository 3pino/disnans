//! デバイスの事実（OS の種類など）と、そのデバイスでの方針（capabilities）を WebView に渡す（ステップ7）。
//!
//! 値は `window.__DISNANS_PLATFORM__` に、ページの読込より前に同期で入る。入れる仕組み（`js_init_script`）は tauri-kit の `with_platform`。
//! TS の `capabilities()`（app/src/lib/platform.ts）がこれを読む。判定は cfg! で決まり、UA 文字列は使わない。
//! 値が無い・壊れている項目は TS が従来どおり推測する（UA 側。安全側）。
//!
//! 方針（capabilities）の表は disnans-client-core（`platform.rs`）が 1 か所で持つ（ステップ8・V1）。
//! ここは、Tauri のデバイスの事実（cfg）を集めて渡すだけ。

use disnans_client_core::{host_os, PlatformInfo, Surface};

/// WebView のグローバルの名前（app/src/lib/platformGlobal.ts と同じ）
pub const GLOBAL_NAME: &str = "__DISNANS_PLATFORM__";

/// 今のビルドのデバイスの事実と方針（Tauri の環境）
pub fn info() -> PlatformInfo {
    disnans_client_core::info_for(
        Surface::Tauri,
        host_os(),
        cfg!(desktop),
        cfg!(target_os = "android"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn os_name_matches_the_build_target() {
        #[cfg(target_os = "windows")]
        assert_eq!(info().os, "windows");
        #[cfg(target_os = "linux")]
        assert_eq!(info().os, "linux");
        #[cfg(target_os = "android")]
        assert_eq!(info().os, "android");
    }

    #[test]
    fn desktop_and_android_are_exclusive() {
        let i = info();
        assert!(!(i.desktop && i.android), "{i:?}");
        if i.android {
            assert_eq!(i.os, "android");
        }
        assert_eq!(i.surface, Surface::Tauri);
    }

    /// この OS のビルドでは、実際の判定が core の表と一致する（CI の windows・linux・android で走る）
    #[test]
    fn this_build_reports_the_matching_row() {
        let i = info();
        assert_eq!(
            i.capabilities,
            disnans_client_core::capabilities_for(Surface::Tauri, i.os, i.desktop, i.android)
        );
    }

    #[test]
    fn init_script_assigns_the_global_once() {
        let script = tauri_kit::platform::init_script(
            GLOBAL_NAME,
            &disnans_client_core::info_for(Surface::Tauri, "linux", true, false),
        );
        assert!(
            script.starts_with("window.__DISNANS_PLATFORM__ = {"),
            "{script}"
        );
        assert!(script.ends_with("};"), "{script}");
        assert!(script.contains(r#""os":"linux""#), "{script}");
        assert!(script.contains(r#""surface":"tauri""#), "{script}");
        assert!(script.contains(r#""rustApi":true"#), "{script}");
        assert!(script.contains(r#""nativeScreen":"linux""#), "{script}");
    }
}
