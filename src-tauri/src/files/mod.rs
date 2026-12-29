//! Commands for opening and saving. Contents travel as raw bytes, because JSON is slow for large files.

mod charset;
mod format;
mod store;

use std::path::PathBuf;

use tauri::{
    AppHandle, State, WebviewWindow,
    ipc::{InvokeBody, Request, Response},
};
use tauri_plugin_dialog::DialogExt;

pub use store::{DocumentInfo, Documents};

use self::charset::Charset;
use crate::error::AppError;

/// An empty document. It gets a file when it is saved for the first time.
#[tauri::command]
pub fn new_document(documents: State<'_, Documents>) -> DocumentInfo {
    documents.create()
}

/// Shows the system open dialog. Returns nothing if the user cancels.
#[tauri::command(async)]
pub fn open_document(
    app: AppHandle,
    window: WebviewWindow,
    documents: State<'_, Documents>,
) -> Result<Option<DocumentInfo>, AppError> {
    #[cfg(feature = "harness")]
    if let Some(opened) = crate::harness::open(&app, &window, &documents) {
        return opened;
    }

    let picked = app.dialog().file().set_parent(&window).blocking_pick_file();
    let Some(path) = picked.and_then(|file| file.into_path().ok()) else {
        return Ok(None);
    };
    documents.open(&path).map(Some)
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

/// Where the originals are of files whose save was cut off, for example by a power cut.
#[tauri::command]
pub fn interrupted_saves(documents: State<'_, Documents>) -> Vec<PathBuf> {
    documents.interrupted_saves()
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
