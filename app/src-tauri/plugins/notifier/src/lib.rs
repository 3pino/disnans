//! Android の通知・通話・共有など。通知は Pinohub が受け取ってこのアプリに渡し、システム通知はこのアプリが出す
//! （FCM などには依存しない）。コマンドは Rust 側で処理せず、そのまま Kotlin のプラグインに渡る。

use tauri::{
    plugin::{Builder, TauriPlugin},
    Runtime,
};

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("notifier")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            _api.register_android_plugin("dev.disnans.notifier", "NotifierPlugin")?;
            Ok(())
        })
        .build()
}
