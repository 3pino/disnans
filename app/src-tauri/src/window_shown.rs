//! Whether the main window can be seen: shown (not in the tray) and not minimized. The page cannot always know it by
//! itself: WebView2 keeps `document.visibilityState` at "visible" when the window is hidden or minimized.
//! Screen and camera sharing use it (app/src/lib/windowShown.ts).
//! A Wayland compositor does not tell an app that its window is minimized, so there it stays "shown".

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager};

/// Told to the page when the value changes (app/src/lib/windowShown.ts has the same name)
const EVENT: &str = "disnans:window-shown";

/// What the page was told last
pub struct WindowShown(AtomicBool);

impl Default for WindowShown {
    fn default() -> Self {
        Self(AtomicBool::new(true))
    }
}

fn current(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_none_or(|w| w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false))
}

/// Call after the window was shown or hidden, and on its resize and focus events (a minimize and a restore arrive as
/// those)
pub fn update(app: &AppHandle) {
    let shown = current(app);
    if app.state::<WindowShown>().0.swap(shown, Ordering::SeqCst) != shown {
        let _ = app.emit(EVENT, shown);
    }
}

/// The value as the page starts to listen
#[tauri::command]
pub fn window_shown(app: AppHandle) -> bool {
    let shown = current(&app);
    app.state::<WindowShown>().0.store(shown, Ordering::SeqCst);
    shown
}
