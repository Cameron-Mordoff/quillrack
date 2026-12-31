//! Commands for opening and saving. Contents travel as raw bytes, because JSON is slow for large files.

mod charset;
mod format;
mod store;

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{
    AppHandle, State, WebviewWindow,
    ipc::{InvokeBody, Request, Response},
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

pub use format::LineEnding;
pub use store::{DocumentInfo, Documents, Restored, SavedDocument, Unsaved};

use self::charset::Charset;
use crate::error::AppError;

/// The files of one open dialog. One that cannot be opened does not stop the others.
#[derive(Default, Serialize)]
pub struct Opened {
    documents: Vec<DocumentInfo>,
    failed: Vec<AppError>,
}

impl Opened {
    pub fn new(documents: &Documents, paths: impl IntoIterator<Item = impl AsRef<Path>>) -> Self {
        paths.into_iter().map(|path| documents.open(path.as_ref())).collect()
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

/// An empty document. It gets a file when it is saved for the first time.
#[tauri::command]
pub fn new_document(name: String, documents: State<'_, Documents>) -> DocumentInfo {
    documents.create(name)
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
pub fn open_documents(app: AppHandle, window: WebviewWindow, documents: State<'_, Documents>) -> Opened {
    #[cfg(feature = "harness")]
    if let Some(opened) = crate::harness::open(&app, &window, &documents) {
        return opened;
    }

    let picked = app.dialog().file().set_parent(&window).blocking_pick_files().unwrap_or_default();
    Opened::new(&documents, picked.into_iter().filter_map(|file| file.into_path().ok()))
}

/// Opens the file that was closed last. Returns nothing if there is none.
#[tauri::command(async)]
pub fn reopen_closed_document(documents: State<'_, Documents>) -> Result<Option<DocumentInfo>, AppError> {
    documents.reopen_closed()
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

#[tauri::command(async)]
pub fn save_document(request: Request<'_>, documents: State<'_, Documents>) -> Result<bool, AppError> {
    let (id, text) = id_and_text(&request)?;
    documents.save(id, text)
}

/// Shows the system save dialog. Returns nothing if the user cancels.
#[tauri::command(async)]
pub fn save_document_as(
    request: Request<'_>,
    app: AppHandle,
    window: WebviewWindow,
    documents: State<'_, Documents>,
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

    ask(folder, name).map(|path| documents.save_as(id, &path, &bytes)).transpose()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Answer {
    Save,
    Discard,
    Cancel,
}

/// Asks what to do with unsaved changes. Every way out other than the first two buttons is Cancel.
#[tauri::command(async)]
pub fn ask_to_save(
    id: u32,
    app: AppHandle,
    window: WebviewWindow,
    documents: State<'_, Documents>,
) -> Result<Answer, AppError> {
    let question = format!("Do you want to save the changes to \"{}\"?", documents.name(id)?);
    #[cfg(feature = "harness")]
    if let Some(answer) = crate::harness::answer() {
        return Ok(answer);
    }

    let warning = "Your changes will be lost if you don't save them.";
    // macOS shows the title as the bold first line. On Windows it is the title of the window.
    let (title, message) = if cfg!(target_os = "macos") {
        (question, warning.to_owned())
    } else {
        ("Quillrack".to_owned(), format!("{question}\n\n{warning}"))
    };
    let [save, discard, cancel] = ["Save", "Don't Save", "Cancel"].map(str::to_owned);
    let dialog = app.dialog().message(message).title(title).parent(&window);
    let dialog = dialog.kind(MessageDialogKind::Warning).buttons(MessageDialogButtons::YesNoCancelCustom(
        save.clone(),
        discard.clone(),
        cancel,
    ));
    Ok(match dialog.blocking_show_with_result() {
        MessageDialogResult::Custom(button) if button == save => Answer::Save,
        MessageDialogResult::Custom(button) if button == discard => Answer::Discard,
        _ => Answer::Cancel,
    })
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
