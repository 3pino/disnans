use tauri_kit::BuilderExt;

mod platform;

#[cfg(desktop)]
mod dev_plugins;

#[cfg(desktop)]
mod recent_images;

#[cfg(any(desktop, target_os = "android"))]
mod client_storage;

#[cfg(all(test, desktop))]
mod client_storage_tests;

#[cfg(any(desktop, target_os = "android"))]
mod api_bridge;

// デスクトップは ws 依存と同じ OS だけ
#[cfg(any(all(desktop, any(windows, target_os = "linux")), target_os = "android"))]
mod chat_bridge;

#[cfg(desktop)]
mod snapshot;

#[cfg(any(all(desktop, any(windows, target_os = "linux")), target_os = "android"))]
mod diag;

#[cfg(desktop)]
mod desktop_notify;

#[cfg(desktop)]
mod dev_cli;
#[cfg(desktop)]
mod dev_eval;
#[cfg(desktop)]
mod dev_screenshot;
mod downloads;

#[cfg(desktop)]
mod os_drop;
#[cfg(desktop)]
mod os_drop_sessions;
#[cfg(desktop)]
mod os_drop_walk;

#[cfg(desktop)]
mod window_shown;

#[cfg(target_os = "linux")]
mod linux_capture;

/// 他のアプリから共有されたファイルを読む（Android）。
/// notifier プラグインがキャッシュの `disnans-share/` にコピーしたものだけを読み、読んだら消す。
/// 大きなファイルを base64 の JSON にせず、バイナリのまま WebView に渡すためのコマンド。
#[cfg(target_os = "android")]
#[tauri::command]
fn read_shared_file(path: String) -> Result<tauri::ipc::Response, String> {
    let p = std::fs::canonicalize(&path).map_err(|e| format!("共有されたファイルを開けません: {e}"))?;
    if !p.ancestors().skip(1).any(|a| a.file_name().is_some_and(|n| n == "disnans-share")) {
        return Err("共有されたファイルではありません".into());
    }
    let bytes = std::fs::read(&p).map_err(|e| format!("共有されたファイルを読み込めません: {e}"))?;
    let _ = std::fs::remove_file(&p);
    if let Some(dir) = p.parent() {
        // 共有1回分のフォルダが空になったら消す
        let _ = std::fs::remove_dir(dir);
    }
    Ok(tauri::ipc::Response::new(bytes))
}

/// Remove an unread staged file under `disnans-share/` without loading it into memory (Android).
#[cfg(target_os = "android")]
#[tauri::command]
fn discard_shared_file(path: String) -> Result<(), String> {
    let Ok(p) = std::fs::canonicalize(&path) else { return Ok(()); };
    if !p.ancestors().skip(1).any(|a| a.file_name().is_some_and(|n| n == "disnans-share")) {
        return Err("共有されたファイルではありません".into());
    }
    let _ = std::fs::remove_file(&p);
    if let Some(dir) = p.parent() {
        let _ = std::fs::remove_dir(dir);
    }
    Ok(())
}

/// WebKitGTK で getUserMedia / WebRTC を使えるようにする（通話用）。
/// 動くには、システムに GStreamer のプラグイン（gst-plugins-good / -bad、libnice の gstreamer プラグイン）が要る。
#[cfg(target_os = "linux")]
fn enable_webrtc(app: &tauri::App) {
    use tauri::Manager;
    use webkit2gtk::{SettingsExt, WebViewExt};

    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let _ = window.with_webview(|webview| {
        let wv = webview.inner();
        if let Some(settings) = WebViewExt::settings(&wv) {
            let was_on = settings.enables_media_stream();
            settings.set_enable_media_stream(true);
            settings.set_enable_webrtc(true);
            settings.set_enable_mediasource(true);
            // navigator.mediaDevices は JS のグローバルを作るときに設定を見て決まる。
            // setup はページの読み込みが始まったあとに走りうるので、設定を変えたときは読み込み直して確実に反映する
            if !was_on {
                WebViewExt::reload(&wv);
            }
        }
    });
}

/// Starts in the tray, without showing the window
#[cfg(desktop)]
const HIDDEN_ARG: &str = "--hidden";

/// Told to the page when the window is closed to the tray (app/src/lib/windowClosed.ts has the same name)
#[cfg(desktop)]
const WINDOW_CLOSED_EVENT: &str = "disnans:window-closed";

/// Whether the app shows its window as it starts. The window is made hidden (tauri.<os>.conf.json), so that a start in
/// the tray does not flash it. After an update the plugin has already shown or hidden it as it was, whatever the
/// arguments say
#[cfg(desktop)]
fn shows_window_at_start<S: AsRef<std::ffi::OsStr>>(
    args: impl IntoIterator<Item = S>,
    restored: Option<&[tauri_plugin_update_restart::RestoredWindow]>,
) -> bool {
    let placed = restored.is_some_and(|windows| windows.iter().any(|w| w.label == "main"));
    !placed && !args.into_iter().any(|a| a.as_ref() == HIDDEN_ARG)
}

#[cfg(desktop)]
fn show_main_window(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        window_shown::update(app);
    }
}

/// ウィンドウを閉じても隠すだけなので、アプリを終えるのはトレイの「終了」だけ。
/// Linux（libayatana-appindicator）はアイコンのクリックを受け取れず、クリックでメニューが開く
#[cfg(desktop)]
fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let open = MenuItemBuilder::with_id("tray-open", "開く").build(app)?;
    let quit = MenuItemBuilder::with_id("tray-quit", "終了").build(app)?;
    let menu = MenuBuilder::new(app).items(&[&open, &quit]).build()?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Disnans")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-open" => show_main_window(app),
            "tray-quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Android の証明書: rustls-native-certs は openssl-probe の既定の場所（/etc/ssl）しか見ないので、
/// Android では空になる（webpki は残るので接続は通るが、デバイスの CA は使えない）。
/// Android のシステム CA は OpenSSL と同じ形（<hash>.0 の PEM）の dir なので、SSL_CERT_DIR で指す。
/// 利用者が入れた CA（/data の cacerts-added）は含まれない。
///
/// 環境変数の書き換えは unsafe（他のスレッドが getenv すると競合する）。だから run() の最初に、
/// アプリのスレッドを作る前に呼ぶ。既に指定されていれば何もしない。
#[cfg(target_os = "android")]
fn use_android_system_certs() {
    const SYSTEM_CA_DIR: &str = "/system/etc/security/cacerts";
    if std::env::var_os("SSL_CERT_DIR").is_some() || !std::path::Path::new(SYSTEM_CA_DIR).is_dir() {
        return;
    }
    // SAFETY: run() の先頭で、このプロセスがまだ自前のスレッドを作っていない時点で呼ぶ（上のコメント）
    unsafe { std::env::set_var("SSL_CERT_DIR", SYSTEM_CA_DIR) };
}

/// Linux: WebKitGTK のマイク取り込み（PipeWire）は、既定のバッファだと通話の音が数秒遅れ、
/// しだいに増えることがある（PIPEWIRE_LATENCY=256/48000 で直ることを実機で確認）。
/// 利用者が指定していれば、それを優先する。環境変数の書き換えは unsafe なので、run() の最初に呼ぶ。
#[cfg(target_os = "linux")]
fn set_linux_audio_latency() {
    if std::env::var_os("PIPEWIRE_LATENCY").is_some() {
        return;
    }
    // SAFETY: run() の先頭で、このプロセスがまだ自前のスレッドを作っていない時点で呼ぶ
    unsafe { std::env::set_var("PIPEWIRE_LATENCY", "256/48000") };
}

/// Linux: a video's thumbnail is its first frame drawn on a canvas (lib/videoThumb.ts). With WebKitGTK's GL video
/// sink, a frame decoded by the GPU comes out blank or broken there, so that sink is not used. A value set by the
/// user is kept.
#[cfg(target_os = "linux")]
fn disable_webkit_gl_video_sink() {
    if std::env::var_os("WEBKIT_GST_DISABLE_GL_SINK").is_some() {
        return;
    }
    // SAFETY: called at the start of run(), before this process has made a thread of its own
    unsafe { std::env::set_var("WEBKIT_GST_DISABLE_GL_SINK", "1") };
}

/// OS ごとの追加は先頭に渡す（各項目の後ろにカンマを付ける）。
macro_rules! shared_handler {
    ($($extra:tt)*) => {
        tauri::generate_handler![
            $($extra)*
            api_bridge::api_me,
            api_bridge::api_probe,
            api_bridge::api_users,
            api_bridge::api_prefs,
            api_bridge::api_messages,
            api_bridge::api_search_messages,
            api_bridge::api_read_markers,
            api_bridge::api_plugins,
            api_bridge::api_session,
            api_bridge::api_update_me,
            api_bridge::api_clear_avatar,
            api_bridge::api_set_avatar,
            api_bridge::api_set_prefs,
            downloads::api_download,
            downloads::api_download_open,
            api_bridge::api_device_register,
            api_bridge::api_markdown_tree,
            api_bridge::api_device_prefs_read,
            api_bridge::api_device_prefs_write,
            api_bridge::api_devices_list,
            api_bridge::api_device_delete,
            api_bridge::api_mark_read,
            api_bridge::api_update_session,
            api_bridge::api_cancel_send,
            api_bridge::api_delete_plugin,
            api_bridge::api_sample_notification,
            api_bridge::api_plugin_post_message,
            api_bridge::api_plugin_notify,
            api_bridge::api_create_session,
            api_bridge::api_create_plugin,
            api_bridge::api_upload_file,
            api_bridge::api_upload_abort,
            chat_bridge::chat_start,
            chat_bridge::chat_send,
            chat_bridge::chat_emit,
            chat_bridge::chat_reconnect,
            chat_bridge::chat_stop,
            client_storage::client_storage_read,
            client_storage::client_device_id,
            client_storage::client_storage_write,
            client_storage::client_storage_import,
        ]
    };
}

#[cfg(desktop)]
macro_rules! desktop_handler {
    ($($extra:tt)*) => {
        shared_handler!(
            tauri_kit::commands::open_devtools,
            desktop_notify::desktop_notify,
            recent_images::recent_images,
            os_drop::os_drop_list,
            os_drop::os_drop_read,
            os_drop::os_drop_release,
            dev_plugins::dev_plugins_scan,
            dev_plugins::dev_plugin_read,
            snapshot::screen_snapshot,
            dev_cli::dev_cli_claim_request,
            dev_cli::dev_cli_submit_result,
            window_shown::window_shown,
            $($extra)*
        )
    };
}

#[cfg(any(windows, target_os = "linux", target_os = "android"))]
fn remove_old_files_at_start(app: &tauri::AppHandle) {
    use tauri_plugin_diag::DiagExt;
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some(line) = client_storage::remove_old_files(&app.config().identifier) {
            app.diag().info("data", &line);
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "android")]
    use_android_system_certs();
    #[cfg(target_os = "linux")]
    set_linux_audio_latency();
    #[cfg(target_os = "linux")]
    disable_webkit_gl_video_sink();
    // Before anything keeps a path of the data folder: what Disnans manages moves into its `app/`, and the folder is
    // held while this process runs, so that nothing moves under it
    #[cfg(all(desktop, any(windows, target_os = "linux")))]
    let not_moved = disnans_client_core::LocalStore::move_default_folder_into_app();
    #[cfg(all(desktop, not(any(windows, target_os = "linux"))))]
    let not_moved: Option<String> = None;
    // Before the storage moves below, so that a panic there is recorded too
    #[cfg(all(desktop, any(windows, target_os = "linux")))]
    if let Ok(dir) = tauri_plugin_diag::diag_log::desktop_logs_dir("disnans") {
        diag::install_panic_hook(dir);
    }

    let context: tauri::Context<tauri::Wry> = tauri::generate_context!();

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    // 他のプラグインより先に登録する（先に登録しないと、2つ目のプロセスが立ち上がってしまう）
    #[cfg(desktop)]
    {
        builder = builder.with_single_instance_args(|app, args| {
            if !args.iter().any(|a| a == HIDDEN_ARG) {
                show_main_window(app);
            }
        });
    }

    #[cfg(any(all(desktop, any(windows, target_os = "linux")), target_os = "android"))]
    {
        builder = builder.manage(chat_bridge::ChatHub::default());
    }

    // Windows: no process starts once a sign-out or shutdown begins (it would show a dialog that holds it up)
    builder = builder.with_session_end();
    builder = builder.with_platform(platform::GLOBAL_NAME, &platform::info());
    builder = builder.plugin(tauri_plugin_opener::init());
    #[cfg(any(all(desktop, any(windows, target_os = "linux")), target_os = "android"))]
    {
        builder = builder.plugin(tauri_plugin_diag::init(diag::config()));
        // The server's address, from pinohub (the app has no server setting of its own)
        builder = builder.plugin(tauri_plugin_pinohub::init());
        builder = builder.plugin(tauri_plugin_theme::init("disnans"));
    }
    builder = builder.manage(downloads::DownloadRegistry::default());

    // dialog: 開発用フォルダを選ぶ（デスクトップだけ）
    // fs / clipboard-manager: Linux でのファイルのドロップ（capabilities/linux.json）、クリップボードの画像とピクチャのフォルダの読み込み（capabilities/desktop.json）
    #[cfg(desktop)]
    {
        builder = builder.manage(dev_cli::DevCliState::default());
        builder = builder.with_updater();
        // main ウィンドウは、前に終わったときの大きさ・位置・最大化で開く。プラグインは組み込みのときに読むので、
        // 保存先の引っ越しはこの前に済ませる
        builder = match client_storage::window_state_path(&context.config().identifier) {
            Some(path) => builder.with_window_state_at(path),
            None => builder.with_window_state(),
        };
        builder = builder
            .plugin(tauri_plugin_notification::init())
            .plugin(tauri_plugin_dialog::init())
            .plugin(tauri_plugin_fs::init())
            .plugin(tauri_plugin_clipboard_manager::init());
        #[cfg(not(target_os = "linux"))]
        {
            builder = builder.invoke_handler(desktop_handler!());
        }
        #[cfg(target_os = "linux")]
        {
            builder = builder
                .manage(linux_capture::LinuxScreenState::default())
                .invoke_handler(desktop_handler!(
                    linux_capture::linux_screen_start,
                    linux_capture::linux_screen_stop,
                    linux_capture::linux_screen_update,
                ));
        }
    }
    #[cfg(target_os = "android")]
    {
        builder = builder
            .manage(downloads::DragCancelRegistry::default())
            .invoke_handler(shared_handler!(
                read_shared_file,
                discard_shared_file,
                downloads::api_prepare_drag,
                downloads::api_cancel_drag,
            ))
            .setup(|app| {
                use tauri::Manager;
                use tauri_plugin_diag::DiagExt;
                // The files folder is known only after the diag plugin asked Android
                if let Some(dir) = app.diag().logs_dir() {
                    diag::install_panic_hook(dir.to_path_buf());
                }
                diag::remove_old_logs_at_start(app.handle());
                // 共有の設定と下書きは、アプリのデータの中に置く（Android には HOME が無い）
                client_storage::use_app_data_root(app.path().app_data_dir()?);
                remove_old_files_at_start(app.handle());
                Ok(())
            })
            .plugin(tauri_plugin_apk_updater::init())
            .plugin(tauri_plugin_haptics::init())
            .plugin(tauri_plugin_shizuku::init())
            .plugin(tauri_plugin_media_store::init())
            .plugin(tauri_plugin_system_bars::init())
            .plugin(tauri_plugin_screen::init())
            .plugin(tauri_plugin_notifier::init());
    }

    // Register after the single-instance and window-state plugins
    builder = builder.plugin(tauri_plugin_update_restart::init("disnans"));

    // 画面の取得は、どの画面を共有するかを OS / WebView の選択画面で利用者が選ぶので、アプリ側の確認は省く。
    // Allow は、Windows では WebView2 の確認を省き、Linux では WebKitGTK の要求に答え、Android では OS の許可へ進める
    builder = builder.on_permission_request(|_webview, kind| match kind {
        tauri::webview::PermissionKind::Microphone | tauri::webview::PermissionKind::DisplayCapture => {
            tauri::webview::PermissionResponse::Allow
        }
        _ => tauri::webview::PermissionResponse::Default,
    });

    // ウィンドウを閉じても隠すだけにして、WebSocket と通知の受信のために動き続ける
    #[cfg(desktop)]
    {
        builder = builder.manage(os_drop::OsDropState::default());
        builder = builder.manage(window_shown::WindowShown::default());
        builder = builder.on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                use tauri::{Emitter, Manager};
                api.prevent_close();
                let _ = window.hide();
                // The page may not learn that it is hidden: tell it, so that it stops a video
                let _ = window.emit(WINDOW_CLOSED_EVENT, ());
                window_shown::update(window.app_handle());
            }
            // Minimize and restore arrive as a resize; the focus also changes with them
            tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(_) => {
                use tauri::Manager;
                window_shown::update(window.app_handle());
            }
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop {
                paths, position, ..
            }) => {
                let at = os_drop::PhysicalPoint {
                    x: position.x,
                    y: position.y,
                };
                os_drop::record(window, paths, Some(at));
            }
            _ => {}
        });
        builder = builder.setup(move |app| {
            {
                use tauri_plugin_diag::DiagExt;
                if let Some(line) = &not_moved {
                    app.diag().warn("data", line);
                }
            }
            setup_tray(app)?;
            // Linux の WebKitGTK は、WebRTC とメディアストリーム（getUserMedia）が既定でオフ
            #[cfg(target_os = "linux")]
            enable_webrtc(app);
            #[cfg(any(windows, target_os = "linux"))]
            diag::remove_old_logs_at_start(app.handle());
            // Here, after the single-instance plugin: a second start must not get this far
            #[cfg(any(windows, target_os = "linux"))]
            remove_old_files_at_start(app.handle());
            dev_cli::init(app.handle());
            use tauri_plugin_update_restart::UpdateRestartExt;
            let restored = app.update_restart().restored();
            if shows_window_at_start(std::env::args_os(), restored.as_deref()) {
                show_main_window(app.handle());
            }
            Ok(())
        });
    }

    let app = builder
        .build(context)
        .expect("error while building tauri application");
    app.run(|_app, _event| {
        #[cfg(desktop)]
        {
            use tauri::Manager;
            if matches!(_event, tauri::RunEvent::Exit) {
                _app.state::<dev_cli::DevCliState>().shutdown();
            }
        }
        #[cfg(target_os = "linux")]
        if matches!(_event, tauri::RunEvent::Exit) {
            use tauri::Manager;
            // async runtime と portal の接続が生きている間に、画面共有の資源を外す
            _app.state::<linux_capture::LinuxScreenState>().shutdown();
        }
        #[cfg(any(all(desktop, any(windows, target_os = "linux")), target_os = "android"))]
        if matches!(_event, tauri::RunEvent::Exit) {
            use tauri::Manager;
            _app.state::<chat_bridge::ChatHub>().shutdown_now();
        }
        // Keep this last: nothing runs after it
        #[cfg(target_os = "android")]
        if matches!(_event, tauri::RunEvent::Exit) {
            end_process(_app);
        }
    });
}

/// Ends the process before the event loop calls `std::process::exit`. That runs the C++ static destructors while the
/// system's rendering threads are still alive, and the process sometimes aborts on a destroyed mutex. `_exit` skips
/// them; nothing may depend on them, as Android usually ends a process with SIGKILL.
/// Not needed once tao does this itself (https://github.com/tauri-apps/tao/pull/1365).
#[cfg(target_os = "android")]
fn end_process(app: &tauri::AppHandle) -> ! {
    // What Tauri does after this handler returns
    app.cleanup_before_exit();
    // SAFETY: `_exit` has no preconditions
    unsafe { libc::_exit(0) }
}

#[cfg(all(test, desktop))]
mod tests {
    use super::shows_window_at_start;
    use tauri_plugin_update_restart::RestoredWindow;

    fn window(label: &str, visible: bool) -> RestoredWindow {
        RestoredWindow { label: label.into(), visible }
    }

    #[test]
    fn the_window_shows_at_start_unless_the_start_is_in_the_tray() {
        assert!(shows_window_at_start(["disnans-app"], None));
        assert!(!shows_window_at_start(["disnans-app", "--hidden"], None));
    }

    #[test]
    fn after_an_update_the_window_is_left_as_the_plugin_put_it() {
        // Hidden stays hidden without the argument, and a visible one is not shown again (it may be minimized)
        for visible in [false, true] {
            assert!(!shows_window_at_start(["disnans-app"], Some(&[window("main", visible)])));
        }
        // Nothing was saved for the main window: as at any start
        assert!(shows_window_at_start(["disnans-app"], Some(&[])));
    }
}
