//! `disnans dev mobile`: a phone-sized window with touch styles. The desktop geometry is kept in
//! memory only and put back by `off` and before the app exits, so it is never saved as the
//! window's size. Android itself is not emulated.

use std::sync::Mutex;
use std::time::Duration;

use disnans_client_core::dev_ipc::{MobileAction, MobileResult};
use tauri::{AppHandle, LogicalSize, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::dev_cli::{internal, lock, main_window, Failure, Session};

const WIDTH: f64 = 390.0;
const HEIGHT: f64 = 844.0;
const MIN_HEIGHT: f64 = 480.0;
/// The largest width of the mobile layout (MOBILE_QUERY in src/lib/stores/ui.svelte.ts).
const BREAKPOINT: u32 = 767;

/// The preset height, within the monitor's work area (logical px).
fn mobile_height(work_area: Option<f64>) -> f64 {
    work_area.map_or(HEIGHT, |h| HEIGHT.min(h - 80.0).max(MIN_HEIGHT))
}

/// The desktop window before `mobile on`.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Geometry {
    maximized: bool,
    position: Option<PhysicalPosition<i32>>,
    size: PhysicalSize<u32>,
}

#[derive(Default)]
pub struct Mobile {
    saved: Mutex<Option<Geometry>>,
    /// One window change at a time.
    lifecycle: tokio::sync::Mutex<()>,
}

/// Window changes are asynchronous; waits up to a second for one to happen.
async fn wait_until(done: impl Fn() -> bool) {
    for _ in 0..40 {
        if done() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    // Let the resize events and the layout settle
    tokio::time::sleep(Duration::from_millis(100)).await;
}

fn set_touch_styles(window: &WebviewWindow, on: bool) -> Result<(), Failure> {
    let script = if on {
        "document.documentElement.dataset.devMobile = 'true'"
    } else {
        "delete document.documentElement.dataset.devMobile"
    };
    window.eval(script).map_err(internal)
}

async fn unmaximize(window: &WebviewWindow) -> Result<(), Failure> {
    if window.is_maximized().map_err(internal)? {
        window.unmaximize().map_err(internal)?;
        wait_until(|| !window.is_maximized().unwrap_or(false)).await;
    }
    Ok(())
}

fn check_shown(window: &WebviewWindow) -> Result<(), Failure> {
    if !window.is_visible().map_err(internal)? {
        return Err(("window_hidden", "the window is hidden".to_owned()));
    }
    if window.is_minimized().map_err(internal)? {
        return Err(("window_minimized", "the window is minimized".to_owned()));
    }
    Ok(())
}

impl Mobile {
    pub fn is_active(&self) -> bool {
        lock(&self.saved).is_some()
    }

    fn saved(&self) -> Option<Geometry> {
        *lock(&self.saved)
    }

    /// Keeps the first geometry: a second `on` must not remember the phone size.
    fn remember(&self, geometry: Geometry) {
        lock(&self.saved).get_or_insert(geometry);
    }

    fn forget(&self) {
        *lock(&self.saved) = None;
    }

    async fn enter(&self, window: &WebviewWindow) -> Result<(), Failure> {
        let first = self.saved().is_none();
        let maximized = window.is_maximized().map_err(internal)?;
        unmaximize(window).await?;
        if first {
            self.remember(Geometry {
                maximized,
                position: window.outer_position().ok(),
                size: window.inner_size().map_err(internal)?,
            });
        }
        let work_area = window
            .current_monitor()
            .ok()
            .flatten()
            .map(|monitor| f64::from(monitor.work_area().size.height) / monitor.scale_factor());
        window
            .set_size(LogicalSize::new(WIDTH, mobile_height(work_area)))
            .map_err(internal)?;
        set_touch_styles(window, true)?;
        wait_until(|| measure(window).is_ok_and(|(w, _)| w.abs_diff(WIDTH as u32) <= 1)).await;
        Ok(())
    }

    async fn leave(&self, window: &WebviewWindow) -> Result<(), Failure> {
        let Some(saved) = self.saved() else {
            return Ok(());
        };
        set_touch_styles(window, false)?;
        unmaximize(window).await?;
        window.set_size(saved.size).map_err(internal)?;
        if let Some(position) = saved.position {
            // Not every window system lets a window move itself
            let _ = window.set_position(position);
        }
        wait_until(|| window.inner_size().is_ok_and(|size| size == saved.size)).await;
        if saved.maximized {
            window.maximize().map_err(internal)?;
            wait_until(|| window.is_maximized().unwrap_or(false)).await;
        }
        self.forget();
        Ok(())
    }

    pub async fn run(
        &self,
        app: &AppHandle,
        session: &Session,
        action: MobileAction,
    ) -> Result<MobileResult, Failure> {
        let _lifecycle = self.lifecycle.lock().await;
        session.run(|| Ok(()))?;
        let window = main_window(app)?;
        match action {
            MobileAction::Status => {}
            MobileAction::On => {
                check_shown(&window)?;
                self.enter(&window).await?;
            }
            MobileAction::Off => {
                if self.is_active() {
                    check_shown(&window)?;
                    self.leave(&window).await?;
                }
            }
        }
        let (width, height) = measure(&window)?;
        Ok(MobileResult {
            enabled: self.is_active(),
            width,
            height,
            is_mobile: width <= BREAKPOINT,
        })
    }

    /// Puts the desktop window back (the switch is turned off, or the app exits).
    pub async fn restore(&self, app: &AppHandle) {
        let _lifecycle = self.lifecycle.lock().await;
        if !self.is_active() {
            return;
        }
        let Ok(window) = main_window(app) else {
            return;
        };
        // A hidden or minimized window does not take a new size
        if !window.is_visible().unwrap_or(true) {
            let _ = window.show();
        }
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        if let Err((_, e)) = self.leave(&window).await {
            eprintln!("dev cli: cannot restore the window: {e}");
        }
    }

    /// `restore` without waiting, for a restart.
    pub fn restore_now(&self, app: &AppHandle) {
        let (Some(saved), Ok(window)) = (self.saved(), main_window(app)) else {
            return;
        };
        let _ = window.set_size(saved.size);
        if let Some(position) = saved.position {
            let _ = window.set_position(position);
        }
        if saved.maximized {
            let _ = window.maximize();
        }
        self.forget();
    }
}

/// The inner size in logical px.
fn measure(window: &WebviewWindow) -> Result<(u32, u32), Failure> {
    let size: LogicalSize<f64> = window
        .inner_size()
        .map_err(internal)?
        .to_logical(window.scale_factor().map_err(internal)?);
    Ok((size.width.round() as u32, size.height.round() as u32))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fits_the_height_into_the_work_area() {
        assert_eq!(mobile_height(None), 844.0);
        assert_eq!(mobile_height(Some(1400.0)), 844.0);
        assert_eq!(mobile_height(Some(800.0)), 720.0);
        assert_eq!(mobile_height(Some(400.0)), 480.0);
    }

    #[test]
    fn repeated_on_keeps_the_first_geometry() {
        let mobile = Mobile::default();
        assert!(!mobile.is_active());
        let desktop = Geometry {
            maximized: true,
            position: Some(PhysicalPosition::new(10, 20)),
            size: PhysicalSize::new(1200, 800),
        };
        mobile.remember(desktop);
        mobile.remember(Geometry {
            maximized: false,
            position: None,
            size: PhysicalSize::new(390, 844),
        });
        assert_eq!(mobile.saved(), Some(desktop));
        mobile.forget();
        assert!(!mobile.is_active());
    }
}
