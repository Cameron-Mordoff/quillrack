//! Commands for opening and saving. Contents travel as raw bytes, because JSON is slow for large files.

mod charset;
mod format;
mod store;

use std::{
    mem,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Manager, State, WebviewWindow,
    ipc::{InvokeBody, Request, Response},
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

pub use format::LineEnding;
pub use store::{DocumentInfo, Documents, Found, Restored, SavedDocument, Unsaved};

use self::charset::Charset;
use crate::{error::AppError, recent::Recent};

/// Several files at once. One that cannot be opened does not stop the others.
#[derive(Default, Serialize)]
pub struct Opened {
    documents: Vec<DocumentInfo>,
    failed: Vec<AppError>,
}

impl Opened {
    pub fn new(documents: &Documents, paths: impl IntoIterator<Item = impl AsRef<Path>>) -> Self {
        paths.into_iter().map(|path| documents.open(path.as_ref())).collect()
    }

    fn noted(self, recent: &Recent, documents: &Documents) -> Self {
        recent.add(documents, self.documents.iter().map(|info| info.id));
        self
    }
}

impl FromIterator<Result<DocumentInfo, AppError>> for Opened {
    fn from_iter<T: IntoIterator<Item = Result<DocumentInfo, AppError>>>(results: T) -> Self {
        let mut opened = Self::default();
        for result in results {
            match result {
                Ok(info) => opened.documents.push(info),
                Err(error) => opened.failed.push(error),
            }
        }
        opened
    }
}

/// How a new file is written. The page takes it from the settings.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewFile {
    encoding: String,
    bom: bool,
    /// `None` for what is usual on this system.
    line_ending: Option<LineEnding>,
}

impl NewFile {
    /// Uses UTF-8 for an encoding that it does not know.
    pub fn create(&self, name: String, documents: &Documents) -> DocumentInfo {
        let charset = Charset::named(&self.encoding, self.bom).unwrap_or_default();
        documents.create(name, charset, self.line_ending.unwrap_or(LineEnding::NATIVE))
    }
}

/// An empty document. It gets a file when it is saved for the first time.
#[tauri::command]
pub fn new_document(name: String, kind: NewFile, documents: State<'_, Documents>) -> DocumentInfo {
    kind.create(name, &documents)
}

/// Written by scripts/notices.mjs.
const LICENSES: &str = include_str!("../../third-party-licenses.txt");

/// The licenses of everything in the app that others made.
#[tauri::command(async)]
pub fn open_licenses(documents: State<'_, Documents>) -> DocumentInfo {
    documents.open_built_in("Third-Party Licenses", LICENSES)
}

/// Shows the system open dialog. Returns nothing to open if the user cancels.
#[tauri::command(async)]
pub fn open_documents(
    app: AppHandle,
    window: WebviewWindow,
    documents: State<'_, Documents>,
    recent: State<'_, Recent>,
) -> Opened {
    #[cfg(feature = "harness")]
    if let Some(opened) = crate::harness::open(&app, &window, &documents) {
        return opened.noted(&recent, &documents);
    }

    let picked = app.dialog().file().set_parent(&window).blocking_pick_files().unwrap_or_default();
    let paths = picked.into_iter().filter_map(|file| file.into_path().ok());
    Opened::new(&documents, paths).noted(&recent, &documents)
}

/// Files that were dropped on the window, until the page is ready for them. It never sees the paths.
#[derive(Default)]
pub struct Dropped(Mutex<Vec<PathBuf>>);

impl Dropped {
    pub fn add(&self, paths: &[PathBuf]) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).extend_from_slice(paths);
    }

    pub fn take(&self) -> Vec<PathBuf> {
        mem::take(&mut *self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }
}

/// Opens what was dropped since the last time.
#[tauri::command(async)]
pub fn open_dropped(
    dropped: State<'_, Dropped>,
    documents: State<'_, Documents>,
    recent: State<'_, Recent>,
) -> Opened {
    Opened::new(&documents, dropped.take()).noted(&recent, &documents)
}

/// Opens the file that was closed last. Returns nothing if there is none.
#[tauri::command(async)]
pub fn reopen_closed_document(
    documents: State<'_, Documents>,
    recent: State<'_, Recent>,
) -> Result<Option<DocumentInfo>, AppError> {
    let reopened = documents.reopen_closed()?;
    recent.add(&documents, reopened.iter().map(|info| info.id));
    Ok(reopened)
}

/// Hands over the text once, as UTF-8 without a BOM. Rust does not keep a second copy.
#[tauri::command(async)]
pub fn read_document(id: u32, documents: State<'_, Documents>) -> Result<Response, AppError> {
    documents.take_text(id).map(|text| Response::new(text.into_bytes()))
}

/// For the save commands. The body is the raw text, and a header says which document it belongs to.
fn id_and_text<'a>(request: &'a Request<'_>) -> Result<(u32, &'a [u8]), AppError> {
    let id = request.headers().get("document-id").and_then(|id| id.to_str().ok()?.parse().ok());
    match (id, request.body()) {
        (Some(id), InvokeBody::Raw(text)) => Ok((id, text)),
        _ => Err(AppError::InvalidText),
    }
}

/// The header `write-again` says that a deleted file should come back.
#[tauri::command(async)]
pub fn save_document(request: Request<'_>, documents: State<'_, Documents>) -> Result<bool, AppError> {
    let (id, text) = id_and_text(&request)?;
    documents.save(id, text, request.headers().contains_key("write-again"))
}

/// Which of these documents were changed or deleted by another program.
#[tauri::command]
pub async fn check_documents(ids: Vec<u32>, app: AppHandle) -> Vec<Found> {
    let check = move || {
        let documents = app.state::<Documents>();
        ids.into_iter().filter_map(|id| documents.check(id)).collect()
    };
    // A share that is offline takes many seconds to say so. The few threads that run the commands must
    // not wait for that, or nothing could be saved meanwhile.
    tauri::async_runtime::spawn_blocking(check).await.unwrap_or_default()
}

/// The text of a newer version that `check_documents` found, as UTF-8.
#[tauri::command(async)]
pub fn read_newer(id: u32, version: u32, documents: State<'_, Documents>) -> Result<Response, AppError> {
    documents.newer_text(id, version).map(|text| Response::new(text.into_bytes()))
}

/// The editor shows the newer version now.
#[tauri::command(async)]
pub fn accept_newer(id: u32, version: u32, documents: State<'_, Documents>) -> Result<(), AppError> {
    documents.accept_newer(id, version)
}

/// Lets the next save replace the newer version.
#[tauri::command(async)]
pub fn keep_mine(id: u32, version: u32, documents: State<'_, Documents>) -> Result<DocumentInfo, AppError> {
    documents.keep_mine(id, version)
}

/// Shows the system save dialog. Returns nothing if the user cancels.
#[tauri::command(async)]
pub fn save_document_as(
    request: Request<'_>,
    app: AppHandle,
    window: WebviewWindow,
    documents: State<'_, Documents>,
    recent: State<'_, Recent>,
) -> Result<Option<DocumentInfo>, AppError> {
    let (id, text) = id_and_text(&request)?;
    let bytes = documents.encode(id, text)?;
    let (folder, name) = documents.save_as_suggestion(id)?;
    let ask = |folder: Option<PathBuf>, name: String| {
        let mut dialog = app.dialog().file().set_parent(&window).set_file_name(name);
        if let Some(folder) = folder {
            dialog = dialog.set_directory(folder);
        }
        dialog.blocking_save_file()?.into_path().ok()
    };
    #[cfg(feature = "harness")]
    let ask = |folder, name| crate::harness::save_as(ask).unwrap_or_else(|| ask(folder, name));

    let Some(path) = ask(folder, name) else { return Ok(None) };
    let info = documents.save_as(id, &path, &bytes)?;
    recent.add(&documents, [id]);
    Ok(Some(info))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Answer {
    Save,
    Discard,
    Cancel,
}

/// Asks what to do with unsaved changes. Every way out other than the first two buttons is Cancel.
/// `is_missing` says that the file was deleted.
#[tauri::command(async)]
pub fn ask_to_save(
    id: u32,
    is_missing: bool,
    app: AppHandle,
    window: WebviewWindow,
    documents: State<'_, Documents>,
) -> Result<Answer, AppError> {
    let name = documents.name(id)?;
    let (question, warning) = if is_missing {
        let warning = "The file was deleted or moved. Its text will be lost if you don't save it.";
        (format!("Do you want to save \"{name}\" again?"), warning)
    } else {
        let warning = "Your changes will be lost if you don't save them.";
        (format!("Do you want to save the changes to \"{name}\"?"), warning)
    };
    let [save, discard, cancel] = ["Save", "Don't Save", "Cancel"].map(str::to_owned);
    let buttons = MessageDialogButtons::YesNoCancelCustom(save, discard, cancel);
    Ok(ask(&app, &window, question, warning, buttons))
}

/// Asks before a save brings back a file that was deleted.
#[tauri::command(async)]
pub fn ask_to_write_again(
    id: u32,
    app: AppHandle,
    window: WebviewWindow,
    documents: State<'_, Documents>,
) -> Result<bool, AppError> {
    let question = format!("Do you want to save \"{}\" again?", documents.name(id)?);
    let warning = "The file was deleted or moved after you opened it.";
    let buttons = MessageDialogButtons::OkCancelCustom("Save".to_owned(), "Cancel".to_owned());
    Ok(matches!(ask(&app, &window, question, warning, buttons), Answer::Save))
}

fn ask(
    app: &AppHandle,
    window: &WebviewWindow,
    question: String,
    warning: &str,
    buttons: MessageDialogButtons,
) -> Answer {
    #[cfg(feature = "harness")]
    if let Some(answer) = crate::harness::answer() {
        return answer;
    }

    // macOS shows the title as the bold first line. On Windows it is the title of the window.
    let (title, message) = if cfg!(target_os = "macos") {
        (question, warning.to_owned())
    } else {
        ("Quillrack".to_owned(), format!("{question}\n\n{warning}"))
    };
    let dialog = app.dialog().message(message).title(title).parent(window);
    match dialog.kind(MessageDialogKind::Warning).buttons(buttons).blocking_show_with_result() {
        MessageDialogResult::Custom(button) if button == "Save" => Answer::Save,
        MessageDialogResult::Custom(button) if button == "Don't Save" => Answer::Discard,
        _ => Answer::Cancel,
    }
}

/// Opens the originals of files whose save was cut off, for example by a power cut.
#[tauri::command(async)]
pub fn open_backups(documents: State<'_, Documents>) -> Opened {
    Opened::new(&documents, documents.interrupted_saves())
}

/// Reads the file again as another encoding. `read_document` then returns the new text.
#[tauri::command(async)]
pub fn reopen_document_as(
    id: u32,
    encoding: String,
    documents: State<'_, Documents>,
) -> Result<DocumentInfo, AppError> {
    let charset = Charset::named(&encoding, false).ok_or(AppError::UnknownEncoding)?;
    documents.reopen_as(id, charset)
}

/// Changes the encoding that the next save uses.
#[tauri::command]
pub fn convert_document(
    id: u32,
    encoding: String,
    bom: bool,
    documents: State<'_, Documents>,
) -> Result<DocumentInfo, AppError> {
    let charset = Charset::named(&encoding, bom).ok_or(AppError::UnknownEncoding)?;
    documents.convert(id, charset)
}

#[tauri::command]
pub fn close_document(id: u32, documents: State<'_, Documents>) {
    documents.close(id);
}
