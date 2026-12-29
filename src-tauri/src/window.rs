//! Closing the window and quitting. Only the page knows what is unsaved, so it gets to ask first.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Manager, State, WebviewWindow, Window, WindowEvent, menu::MenuEvent};

use crate::shared::menu;

/// What the close button runs. On macOS, an app stays open without a window.
const CLOSE: &str = if cfg!(target_os = "macos") { "window.close" } else { "app.quit" };

/// Whether there is something to ask about. The page keeps this up to date.
#[derive(Default)]
pub struct Unsaved(AtomicBool);

#[tauri::command]
pub fn set_unsaved(unsaved: bool, state: State<'_, Unsaved>) {
    state.0.store(unsaved, Ordering::Relaxed);
}

fn is_unsaved(app: &AppHandle) -> bool {
    app.state::<Unsaved>().0.load(Ordering::Relaxed)
}

/// For the close button and Alt+F4.
pub fn on_event(window: &Window, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else { return };
    let app = window.app_handle();
    // Without anything unsaved, Windows can close even if the page does not respond.
    if (cfg!(target_os = "macos") || is_unsaved(app)) && menu::run(app, CLOSE) {
        api.prevent_close();
    }
}

/// Brings the window back first if it was closed, because every command needs it.
pub fn on_menu(app: &AppHandle, event: MenuEvent) {
    let id = event.id().0.as_str();
    let shown = id != "app.quit" && show(app);
    // The window comes back with an empty new file.
    if !(shown && id == "file.new") {
        menu::run(app, id);
    }
}

/// Returns true if the window was closed until now.
pub fn show(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window("main") else { return false };
    if window.is_visible().unwrap_or(true) || window.is_minimized().unwrap_or(false) {
        return false;
    }
    let _ = window.show().and_then(|()| window.set_focus());
    true
}

/// For a click on the Dock icon.
#[cfg(target_os = "macos")]
pub fn reopen(app: &AppHandle) {
    if !show(app)
        && let Some(window) = app.get_webview_window("main")
        && window.is_minimized().unwrap_or(false)
    {
        let _ = window.unminimize();
    }
}

/// The page has asked about everything unsaved. Not used on Windows, where closing means quitting.
#[tauri::command(async)]
pub fn close_window(window: WebviewWindow) -> Result<(), String> {
    let close = || {
        if window.is_fullscreen()? {
            // macOS would leave an empty full-screen space behind.
            window.set_fullscreen(false)?;
            for _ in 0..40 {
                std::thread::sleep(std::time::Duration::from_millis(50));
                if !window.is_fullscreen()? {
                    break;
                }
            }
        }
        window.hide()
    };
    close().map_err(|error: tauri::Error| error.to_string())
}

/// The page has asked about everything unsaved.
#[tauri::command]
pub fn quit(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn set_title(title: String, window: WebviewWindow) -> Result<(), String> {
    window.set_title(&title).map_err(|error| error.to_string())
}

/// For Quit in the Dock and for logging out, which do not go through the menu.
#[cfg(target_os = "macos")]
pub fn ask_before_quitting(app: &AppHandle) {
    let app = app.clone();
    let installed = crate::shared::quit_macos::ask_before_quitting(move || {
        !(is_unsaved(&app) && menu::run(&app, "app.quit"))
    });
    if !installed {
        eprintln!("Quit from the Dock will not ask about unsaved changes");
    }
}
