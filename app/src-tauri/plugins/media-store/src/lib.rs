//! 添付・共有フォルダのファイルの保存（MediaStore の Downloads）と、保存したファイルを開く操作（Android だけ）。
//! 実体は Kotlin のこのプラグインにある。呼び出しは Rust（app の downloads.rs）から、下のハンドルを通して行うので、
//! WebView 側の権限は増えない。

#[cfg(target_os = "android")]
use tauri::{plugin::PluginHandle, Manager};
use tauri::{
    plugin::{Builder, TauriPlugin},
    Runtime,
};

/// Kotlin のプラグインを呼び出すハンドル（Android だけ）。JSON の形は呼び出し側（app）が決める
#[cfg(target_os = "android")]
pub struct MediaHandle<R: Runtime>(pub PluginHandle<R>);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("media-store")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                let handle =
                    _api.register_android_plugin("dev.disnans.mediastore", "MediaStorePlugin")?;
                _app.manage(MediaHandle(handle));
            }
            Ok(())
        })
        .build()
}
