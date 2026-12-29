//! Stand-ins for automated tests. Compiled only with `--features harness`, never in a release.

use std::{
    env, fs,
    path::{Path, PathBuf},
};

use tauri::{
    AppHandle, Manager, WebviewWindow,
    ipc::Channel,
    menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder},
};
use tauri_plugin_dialog::DialogExt;

use crate::{
    error::AppError,
    files::{DocumentInfo, Documents},
};

/// Set by scripts/harness.mjs: a temp folder that holds copies of the test files.
const DIR: &str = "QUILLRACK_HARNESS_DIR";
/// Set by scripts/mac-sandbox-check.sh: the one file that run may open.
const ONLY: &str = "QUILLRACK_HARNESS_ONLY";
/// `dialog` shows the real open dialog. Anything else opens the file directly.
const PICK: &str = "QUILLRACK_HARNESS_PICK";
/// A file outside the sandbox that the app must not be able to read.
const FORBIDDEN: &str = "QUILLRACK_HARNESS_FORBIDDEN";

type Opened = Result<Option<DocumentInfo>, AppError>;

/// Takes the place of the open dialog. `None` means "not a test run, show the real dialog".
/// Every mode refuses files outside the test, so a broken test cannot touch the user's own files.
pub fn open(app: &AppHandle, window: &WebviewWindow, documents: &Documents) -> Option<Opened> {
    if let Some(dir) = env::var_os(DIR) {
        return Some(next_in_folder(Path::new(&dir)).map(|path| documents.open(&path)).transpose());
    }
    let only = PathBuf::from(env::var_os(ONLY)?);
    Some(open_only(&only, app, window, documents))
}

/// Each call uses up one line of `<dir>/pick`, which holds the file names in order.
fn next_in_folder(dir: &Path) -> Option<PathBuf> {
    let dir = fs::canonicalize(dir).ok()?;
    let list = fs::read_to_string(dir.join("pick")).ok()?;
    let (name, rest) = list.split_once('\n').unwrap_or((&list, ""));
    fs::write(dir.join("pick"), rest).ok()?;
    let path = fs::canonicalize(dir.join(name.trim())).ok()?;
    path.starts_with(&dir).then_some(path)
}

/// The first launch opens the file and remembers it. Later launches reopen it from that token alone,
/// which is what the app has to do after a restart. The file name is unique to each run of the script.
fn open_only(only: &Path, app: &AppHandle, window: &WebviewWindow, documents: &Documents) -> Opened {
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

/// What to run, as JSON. The scripts set it.
#[tauri::command]
pub fn harness_scenario() -> Option<String> {
    env::var("QUILLRACK_HARNESS_SCENARIO").ok()
}

/// Writes the result where scripts/harness.mjs waits for it. The rename makes it appear complete.
/// Without a folder it goes to standard output, which works inside the macOS sandbox too.
#[tauri::command]
pub fn harness_report(report: String) -> Result<(), AppError> {
    let Some(dir) = env::var_os(DIR).map(PathBuf::from) else {
        report_sandbox();
        println!("HARNESS report={report}");
        return Ok(());
    };
    let (partial, done) = (dir.join("result.partial"), dir.join("result.json"));
    fs::write(&partial, report)
        .and_then(|()| fs::rename(&partial, &done))
        .map_err(|source| AppError::Save { name: "result.json".into(), source })
}

/// Adds a native menu with one item per `(id, shortcut)`, and reports the ID of each item that runs.
#[tauri::command(async)]
pub fn harness_menu(
    app: AppHandle,
    items: Vec<(String, String)>,
    ran: Channel<String>,
) -> Result<(), String> {
    let build = || {
        let mut test = SubmenuBuilder::new(&app, "Test");
        for (id, shortcut) in &items {
            test = test.item(&MenuItemBuilder::with_id(id, id).accelerator(shortcut).build(&app)?);
        }
        app.set_menu(MenuBuilder::new(&app).item(&test.build()?).build()?)
    };
    build().map_err(|error| error.to_string())?;
    app.on_menu_event(move |_, event| {
        let _ = ran.send(event.id().0.clone());
    });
    Ok(())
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
