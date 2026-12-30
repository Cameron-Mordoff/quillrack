//! Closing the window and quitting. The page writes down what is open first, and asks about unsaved
//! changes only if that is not possible.

use std::{
    path::PathBuf,
    sync::{
        Mutex, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use tauri::{
    AppHandle, DragDropEvent, Manager, State, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent,
    menu::MenuEvent, utils::config::WindowConfig,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

#[cfg(windows)]
use crate::shared::{
    admin_windows,
    page_crash_windows::{self, Crash},
};
use crate::{
    files::Dropped,
    session::Session,
    shared::{menu, window_place::WindowPlace},
};

/// Opens a window where it was the last time.
pub fn open(app: &AppHandle, config: &WindowConfig) -> tauri::Result<()> {
    let place = app.state::<WindowPlace>();
    // Hidden at first, so that it does not jump.
    let window = WebviewWindowBuilder::from_config(app, config)?.visible(!place.is_known()).build()?;
    if place.is_known() {
        let restored = place.restore(&window);
        window.show()?;
        if let Err(error) = restored {
            eprintln!("The window could not go back to its place: {error}");
        }
    }
    #[cfg(windows)]
    watch_page(&window)?;
    Ok(())
}

/// The page keeps this up to date.
#[derive(Default)]
pub struct Unsaved {
    /// Whether closing now could lose something that is not written down yet.
    now: AtomicBool,
    /// The user turned off that unsaved text is written down.
    is_never_kept: AtomicBool,
}

#[tauri::command]
pub fn set_unsaved(unsaved: bool, is_never_kept: bool, state: State<'_, Unsaved>) {
    state.now.store(unsaved, Ordering::Relaxed);
    state.is_never_kept.store(is_never_kept, Ordering::Relaxed);
}

fn is_unsaved(app: &AppHandle) -> bool {
    app.state::<Unsaved>().now.load(Ordering::Relaxed)
}

fn is_never_kept(app: &AppHandle) -> bool {
    app.state::<Unsaved>().is_never_kept.load(Ordering::Relaxed)
}

pub fn on_event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => app.state::<WindowPlace>().track(window),
        // The close button and Alt+F4.
        WindowEvent::CloseRequested { api, .. } => {
            if cfg!(target_os = "macos") {
                // An app stays open without a window there, and so do the tabs.
                api.prevent_close();
                let window = window.clone();
                thread::spawn(move || hide(&window));
            } else if menu::run(app, "app.quit") {
                api.prevent_close();
                expect_answer(app);
            }
        }
        WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => open_dropped(app, paths),
        _ => {}
    }
}

/// Tells the page that files were dropped on the window. It opens them as soon as nothing else is going on.
pub fn open_dropped(app: &AppHandle, paths: &[PathBuf]) {
    #[cfg(feature = "harness")]
    let paths = &paths.iter().filter(|path| crate::harness::may_drop(path)).cloned().collect::<Vec<_>>();
    let dropped = app.state::<Dropped>();
    dropped.add(paths);
    if !menu::run(app, "file.openDropped") {
        // The page is not there yet. They must not open much later, together with something else.
        dropped.take();
    }
    // The window that the files came from still has the focus.
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_focus();
    }
}

/// Whether the page was asked to quit and has not reacted yet.
#[derive(Default)]
pub struct Asked(AtomicBool);

/// Without this, a page that hangs would keep the window open forever.
fn expect_answer(app: &AppHandle) {
    const PATIENCE: Duration = Duration::from_secs(5);

    if app.state::<Asked>().0.swap(true, Ordering::Relaxed) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(PATIENCE);
        if !app.state::<Asked>().0.swap(false, Ordering::Relaxed) {
            return;
        }
        let warning = if is_never_kept(&app) {
            "Quillrack is not responding. If you close it now, your unsaved changes are lost."
        } else {
            "Quillrack is not responding. If you close it now, the last few seconds of your typing may \
             be lost. Everything before that comes back at the next start."
        };
        let should_close = !is_unsaved(&app)
            || app
                .dialog()
                .message(warning)
                .title("Quillrack")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom("Close".to_owned(), "Wait".to_owned()))
                .blocking_show();
        if should_close {
            app.exit(0);
        }
    });
}

/// The page has started to quit. It may still have to ask something, which can take any time.
#[tauri::command]
pub fn quitting(asked: State<'_, Asked>) {
    asked.0.store(false, Ordering::Relaxed);
}

/// Brings the window back first if it was closed, because every command needs it.
pub fn on_menu(app: &AppHandle, event: MenuEvent) {
    let id = event.id().0.as_str();
    if id != "app.quit" {
        show(app);
    }
    menu::run(app, id);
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

fn hide(window: &Window) {
    let hide = || {
        if window.is_fullscreen()? {
            // macOS would leave an empty full-screen space behind.
            window.set_fullscreen(false)?;
            for _ in 0..40 {
                thread::sleep(Duration::from_millis(50));
                if !window.is_fullscreen()? {
                    break;
                }
            }
        }
        window.hide()
    };
    if let Err(error) = hide() {
        eprintln!("The window could not be closed: {error}");
    }
}

/// Not used on Windows, where closing means quitting. The tabs stay open.
#[tauri::command(async)]
pub fn close_window(window: Window) {
    hide(&window);
}

/// The page has written down what is open. If that was not possible, it has asked about everything
/// unsaved, and `discard` is true.
#[tauri::command(async)]
pub fn quit(discard: bool, app: AppHandle, session: State<'_, Session>) {
    if discard {
        session.clear();
    } else {
        session.end();
    }
    app.exit(0);
}

/// The app ends, for whatever reason. The page may not know, for example when Windows shuts down.
pub fn on_exit(app: &AppHandle) {
    app.state::<WindowPlace>().save();
    if !is_unsaved(app) {
        app.state::<Session>().end();
    }
}

/// For when Quillrack is started while it is running already.
#[cfg(windows)]
pub fn bring_to_front(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    let _ = window.unminimize().and_then(|()| window.show()).and_then(|()| window.set_focus());
}

/// When the page stopped working lately.
#[derive(Default)]
pub struct Crashes(Mutex<Vec<Instant>>);

/// For a page that stopped working. It starts again and brings back the tabs. Gives up if that does
/// not help, because then it is probably one of the tabs that makes it stop.
pub fn reload(app: &AppHandle) {
    const LATELY: Duration = Duration::from_secs(60);
    const LIMIT: usize = 3;

    let crashes = app.state::<Crashes>();
    let mut crashes = crashes.0.lock().unwrap_or_else(PoisonError::into_inner);
    crashes.retain(|crash| crash.elapsed() < LATELY);
    crashes.push(Instant::now());
    let reload = || app.get_webview_window("main").is_some_and(|window| window.reload().is_ok());
    if crashes.len() > LIMIT || !reload() {
        give_up(app);
    }
}

fn give_up(app: &AppHandle) {
    let quitting = app.clone();
    let kept = if is_never_kept(app) { "" } else { " Your unsaved text is kept." };
    app.dialog()
        .message(format!("The window stopped working, so Quillrack has to close.{kept}"))
        .title("Quillrack")
        .kind(MessageDialogKind::Error)
        .show(move |_| quitting.exit(1));
}

/// Tauri has no event on Windows for a page that stopped working, so this asks WebView2.
#[cfg(windows)]
fn watch_page(window: &WebviewWindow) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    window.with_webview(move |webview| {
        let watching = page_crash_windows::watch(&webview.controller(), move |crash| match crash {
            Crash::Page => reload(&app),
            Crash::Browser => give_up(&app),
        });
        if let Err(error) = watching {
            eprintln!("Quillrack will not notice if the page stops working: {error}");
        }
    })
}

/// Also says if the app runs as administrator, because dropping files does not work then.
#[tauri::command]
pub fn set_title(title: String, window: WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    let title = if admin_windows::is_admin() { format!("{title} [Administrator]") } else { title };
    window.set_title(&title).map_err(|error| error.to_string())
}

/// For Quit in the Dock and for logging out, which do not go through the menu. Usually everything is
/// written down already, and macOS need not wait.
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
