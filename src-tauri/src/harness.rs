//! Stand-ins for automated tests. Compiled only with `--features harness`, never in a release.

use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
};

use tauri::{AppHandle, Manager, State, WebviewWindow, menu::MenuItemKind};
use tauri_plugin_dialog::DialogExt;

use crate::{
    error::AppError,
    files::{Answer, DocumentInfo, Documents, Opened},
    shared::menu,
};

/// Set by scripts/harness.mjs: a temp folder that holds copies of the test files.
const DIR: &str = "QUILLRACK_HARNESS_DIR";
/// Set by scripts/mac-sandbox-check.sh: the one file that run may open.
const ONLY: &str = "QUILLRACK_HARNESS_ONLY";
/// `dialog` shows the real dialogs. Anything else uses the files directly.
const PICK: &str = "QUILLRACK_HARNESS_PICK";
/// Set by the same script for a start that should bring back the tabs of the one before.
const KEEP: &str = "QUILLRACK_HARNESS_KEEP";
/// A file outside the sandbox that the app must not be able to read.
const FORBIDDEN: &str = "QUILLRACK_HARNESS_FORBIDDEN";

/// Takes the place of the open dialog. `None` means "not a test run, show the real dialog".
/// Every mode refuses files outside the test, so a broken test cannot touch the user's own files.
pub fn open(app: &AppHandle, window: &WebviewWindow, documents: &Documents) -> Option<Opened> {
    if let Some(dir) = env::var_os(DIR) {
        return Some(Opened::new(documents, next_in_folder(Path::new(&dir))));
    }
    let only = PathBuf::from(env::var_os(ONLY)?);
    Some(open_only(&only, app, window, documents).transpose().into_iter().collect())
}

/// Takes the place of the save dialog, with the same limits as `open`. `Some(None)` means "cancelled".
/// With `QUILLRACK_HARNESS_ONLY`, a copy goes beside that file with `.copy` at the end of its name.
pub fn save_as(dialog: impl Fn(Option<PathBuf>, String) -> Option<PathBuf>) -> Option<Option<PathBuf>> {
    if let Some(dir) = env::var_os(DIR) {
        let dir = PathBuf::from(dir);
        let name = next_line(&dir.join("save-as")).filter(|name| is_plain_name(name));
        return Some(name.map(|name| dir.join(name)));
    }
    let mut copy = env::var_os(ONLY)?;
    copy.push(".copy");
    let copy = PathBuf::from(copy);
    if !env::var(PICK).is_ok_and(|pick| pick == "dialog") {
        return Some(Some(copy));
    }
    let name = copy.file_name()?.to_string_lossy().into_owned();
    let picked = dialog(copy.parent().map(Path::to_path_buf), name);
    Some(picked.filter(|path| path.file_name() == copy.file_name()))
}

/// Takes the place of every question about saving. Each one uses up a line of `<dir>/answers`.
/// `dialog` asks for real. The sandbox check always saves.
pub fn answer() -> Option<Answer> {
    if env::var_os(ONLY).is_some() {
        return Some(Answer::Save);
    }
    let dir = PathBuf::from(env::var_os(DIR)?);
    Some(match next_line(&dir.join("answers")).as_deref() {
        Some("save") => Answer::Save,
        Some("discard") => Answer::Discard,
        Some("dialog") => return None,
        _ => Answer::Cancel,
    })
}

/// Each call uses up one line of `<dir>/pick`. It holds a file name, or several with `|` between them.
fn next_in_folder(dir: &Path) -> Vec<PathBuf> {
    let Ok(dir) = fs::canonicalize(dir) else { return Vec::new() };
    let names = next_line(&dir.join("pick")).unwrap_or_default();
    let paths = names.split('|').filter_map(|name| fs::canonicalize(dir.join(name)).ok());
    paths.filter(|path| path.starts_with(&dir) && path.is_file()).collect()
}

/// Takes the first line out of a file.
fn next_line(file: &Path) -> Option<String> {
    let list = fs::read_to_string(file).ok()?;
    let (line, rest) = list.split_once('\n').unwrap_or((&list, ""));
    fs::write(file, rest).ok()?;
    Some(line.trim().to_owned())
}

/// Not empty, and nothing that could lead out of the folder.
fn is_plain_name(name: &str) -> bool {
    Path::new(name).file_name().is_some_and(|only| only == name)
}

/// The first launch opens the file and remembers it. Later launches reopen it from that token alone,
/// which is what the app has to do after a restart. The file name is unique to each run of the script.
fn open_only(
    only: &Path,
    app: &AppHandle,
    window: &WebviewWindow,
    documents: &Documents,
) -> Result<Option<DocumentInfo>, AppError> {
    let name = only.file_name().unwrap_or_default();
    let token_error = |source| AppError::Reopen { source };
    let data = app.path().app_data_dir().map_err(|error| token_error(std::io::Error::other(error)))?;
    let token = data.join(name).with_extension("token");

    if let Ok(bytes) = fs::read(&token) {
        // The sandbox must have forgotten the file, or reopening it would prove nothing.
        println!("HARNESS unaided={}", outcome(fs::read(only).map(drop)));
        let (info, fresh) = documents.reopen(&bytes)?;
        println!("HARNESS reopened=stale:{}", fresh.is_some());
        if let Some(fresh) = fresh {
            fs::write(&token, fresh).map_err(token_error)?;
        }
        return Ok(Some(info));
    }

    let path = if env::var(PICK).is_ok_and(|pick| pick == "dialog") {
        let folder = only.parent().unwrap_or(only);
        let dialog = app.dialog().file().set_parent(window).set_directory(folder);
        dialog.blocking_pick_file().and_then(|file| file.into_path().ok())
    } else {
        Some(only.to_path_buf())
    };
    let Some(path) = path.filter(|path| path.file_name() == Some(name)) else {
        println!("HARNESS picked=another file or none, so nothing was opened");
        return Ok(None);
    };
    let info = documents.open(&path)?;
    let bytes = documents.remember(info.id)?;
    fs::create_dir_all(&data).and_then(|()| fs::write(&token, bytes)).map_err(token_error)?;
    println!("HARNESS remembered=yes");
    Ok(Some(info))
}

/// Where the app keeps its own files. Each test has its own, so none sees what another one left.
pub fn data_folder(usual: PathBuf) -> PathBuf {
    if let Some(dir) = env::var_os(DIR) {
        return PathBuf::from(dir).join("app-data");
    }
    // The sandbox check has to use the usual one. It starts the app several times, mostly empty.
    if env::var_os(KEEP).is_none() {
        let _ = fs::remove_dir_all(usual.join("session"));
    }
    usual
}

/// The same limits as `open`, for files that someone drops on the window during a test.
pub fn may_drop(path: &Path) -> bool {
    match (env::var_os(DIR), env::var_os(ONLY)) {
        (Some(dir), _) => path.starts_with(dir),
        (None, Some(only)) => path.file_name() == Path::new(&only).file_name(),
        (None, None) => true,
    }
}

/// What to run, as JSON. The scripts set it.
#[tauri::command]
pub fn harness_scenario() -> Option<String> {
    if let Some(only) = env::var_os(ONLY) {
        println!("HARNESS before={}", outcome(fs::read(only).map(drop)));
    }
    env::var("QUILLRACK_HARNESS_SCENARIO").ok()
}

/// Writes the result where scripts/harness.mjs waits for it. The rename makes it appear complete.
/// Without a folder it goes to standard output, which works inside the macOS sandbox too.
#[tauri::command]
pub fn harness_report(report: String, documents: State<'_, Documents>) -> Result<(), AppError> {
    let Some(dir) = env::var_os(DIR).map(PathBuf::from) else {
        report_sandbox();
        println!("HARNESS backups={}", documents.interrupted_saves().len());
        println!("HARNESS report={report}");
        return Ok(());
    };
    let (partial, done) = (dir.join("result.partial"), dir.join("result.json"));
    fs::write(&partial, report)
        .and_then(|()| fs::rename(&partial, &done))
        .map_err(|source| AppError::Save { name: "result.json".into(), source })
}

/// Closes the window the way the system does. `quit` is for Quit in the Dock of a Mac. `later` waits
/// for a second, so that the page can hang by then.
#[tauri::command]
pub fn harness_close(quit: bool, later: bool, window: WebviewWindow) -> Result<(), String> {
    if later {
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(1));
            let _ = window.close();
        });
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    if quit {
        use objc2::{class, msg_send, runtime::AnyObject};
        // SAFETY: Commands that are not async run on the main thread, as AppKit needs.
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![app, terminate: std::ptr::null_mut::<AnyObject>()];
        }
        return Ok(());
    }
    let _ = quit;
    window.close().map_err(|error| error.to_string())
}

/// Moves the window to `to`, if there is one, and returns where it is: x, y, width, height and if it
/// is maximized.
#[tauri::command]
pub fn harness_place(
    to: Option<(i32, i32, u32, u32, bool)>,
    window: WebviewWindow,
) -> Result<(i32, i32, u32, u32, bool), String> {
    let place = || {
        if let Some((x, y, width, height, maximized)) = to {
            window.set_position(tauri::PhysicalPosition::new(x, y))?;
            window.set_size(tauri::PhysicalSize::new(width, height))?;
            if maximized {
                window.maximize()?;
            }
        }
        let (position, size) = (window.outer_position()?, window.outer_size()?);
        Ok((position.x, position.y, size.width, size.height, window.is_maximized()?))
    };
    place().map_err(|error: tauri::Error| error.to_string())
}

/// The commands that have a check mark in the menu.
#[tauri::command]
pub fn harness_checked(app: AppHandle) -> Vec<String> {
    fn checked(items: Vec<MenuItemKind<tauri::Wry>>) -> Vec<String> {
        let of = |item| match item {
            MenuItemKind::Check(item) if item.is_checked().unwrap_or(false) => vec![item.id().0.clone()],
            MenuItemKind::Submenu(submenu) => checked(submenu.items().unwrap_or_default()),
            _ => vec![],
        };
        items.into_iter().flat_map(of).collect()
    }
    checked(app.menu().and_then(|menu| menu.items().ok()).unwrap_or_default())
}

/// Drops files or folders from the test folder on the window, as if the system had said so.
#[tauri::command(async)]
pub fn harness_drop(names: Vec<String>, app: AppHandle) -> Result<(), String> {
    let dir = env::var_os(DIR).map(PathBuf::from).ok_or("Not a test")?;
    let paths: Vec<_> = names.iter().filter(|name| is_plain_name(name)).map(|name| dir.join(name)).collect();
    crate::window::open_dropped(&app, &paths);
    Ok(())
}

/// The titles in a submenu.
#[tauri::command]
pub fn harness_submenu(id: &str, app: AppHandle) -> Result<Vec<String>, String> {
    let titles = || {
        let Some(menu) = app.menu() else { return Ok(vec![]) };
        let Some(MenuItemKind::Submenu(submenu)) = menu::find(menu.items()?, id)? else { return Ok(vec![]) };
        let items = submenu.items()?.into_iter().filter_map(|item| match item {
            MenuItemKind::MenuItem(item) => Some(item.text()),
            _ => None,
        });
        items.collect::<tauri::Result<_>>()
    };
    titles().map_err(|error| error.to_string())
}

/// Adds a line to a file in the test folder, as a program does that writes a log.
#[tauri::command]
pub fn harness_append(name: String, line: String) -> Result<(), String> {
    let dir = env::var_os(DIR).map(PathBuf::from).filter(|_| is_plain_name(&name));
    let path = dir.ok_or("Not a file in the test folder")?.join(name);
    let file = fs::OpenOptions::new().append(true).open(path);
    file.and_then(|mut file| writeln!(file, "{line}")).map_err(|error| error.to_string())
}

/// Changes a file in the test folder the way most programs save, or deletes it if there are no `bytes`.
/// It can also be the settings file of the test. Returns what it held before.
#[tauri::command]
pub fn harness_write(name: String, bytes: Option<Vec<u8>>) -> Result<Option<String>, String> {
    let is_allowed = is_plain_name(&name) || name == "app-data/settings.json";
    let dir = env::var_os(DIR).map(PathBuf::from).filter(|_| is_allowed);
    let path = dir.ok_or("Not a file in the test folder")?.join(name);
    let before = fs::read(&path).ok().map(|bytes| String::from_utf8_lossy(&bytes).into_owned());
    let changed = match bytes {
        Some(bytes) => {
            let new = path.with_extension("new");
            fs::write(&new, bytes).and_then(|()| fs::rename(&new, &path))
        }
        None => fs::remove_file(&path),
    };
    changed.map(|()| before).map_err(|error| error.to_string())
}

fn outcome(result: std::io::Result<()>) -> String {
    match result {
        Ok(()) => "ALLOWED".to_owned(),
        Err(error) => format!("denied: {error}"),
    }
}

/// Tries what the sandbox should prevent.
fn report_sandbox() {
    println!("HARNESS sandbox={}", env::var("APP_SANDBOX_CONTAINER_ID").unwrap_or_default());
    if let Some(path) = env::var_os(FORBIDDEN) {
        println!("HARNESS forbidden={}", outcome(fs::read(path).map(drop)));
    }
    if let Some(only) = env::var_os(ONLY) {
        let sibling = PathBuf::from(only).with_extension("sibling");
        let created = fs::File::create_new(&sibling).map(drop);
        if created.is_ok() {
            let _ = fs::remove_file(&sibling);
        }
        println!("HARNESS sibling={}", outcome(created));
    }
}
