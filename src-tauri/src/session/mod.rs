//! Brings the open tabs and unsaved text back after a crash. See docs/decisions/0009-recovery.md.
//!
//! The page says when something changed, and sends unsaved text in pieces. Nothing here ever writes
//! to the user's own files.

mod folder;

use std::{
    collections::HashMap,
    io,
    path::PathBuf,
    sync::{Mutex, MutexGuard, PoisonError},
};

use serde::{Deserialize, Serialize};
use tauri::{
    State,
    ipc::{InvokeBody, Request, Response},
};

use self::folder::{Draft, Folder, Writer};
use crate::{
    error::AppError,
    files::{DocumentInfo, Documents, LineEnding, SavedDocument},
};

#[derive(Default, Serialize, Deserialize)]
struct List {
    active: usize,
    tabs: Vec<ListedTab>,
}

#[derive(Serialize, Deserialize)]
struct ListedTab {
    document: SavedDocument,
    /// Unsaved text, and how its lines end.
    draft: Option<(Draft, LineEnding)>,
}

/// The texts of one document that are on disk.
#[derive(Default)]
struct Texts {
    writing: Option<Writer>,
    complete: Option<Draft>,
}

struct Files {
    folder: Folder,
    /// By document ID.
    texts: HashMap<u32, Texts>,
    /// The page has written its own list since it started. Until then, the files may hold unsaved
    /// text that nobody has seen, so they must not be cleared.
    is_current: bool,
}

/// Holds the reason instead if the files cannot be used.
pub struct Session(Mutex<Result<Files, String>>);

/// What the page tells about each tab, in their order.
#[derive(Deserialize)]
pub struct OpenTab {
    id: u32,
    /// How the lines of the text it sent last end. `None` if nothing is unsaved.
    draft: Option<LineEnding>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoredTab {
    document: DocumentInfo,
    /// Whether `read_document` has the text on disk.
    has_file_text: bool,
    /// If `read_draft` has unsaved text, this is how its lines end.
    draft: Option<LineEnding>,
}

/// Everything the page needs when it starts.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Start {
    empty: DocumentInfo,
    tabs: Vec<RestoredTab>,
    /// Which of `tabs` to show.
    active: usize,
    failed: Vec<AppError>,
    /// Whether unsaved text can be kept from now on.
    can_recover: bool,
    /// Copies of files whose save was cut off, for example by a power cut.
    backups: Vec<PathBuf>,
}

fn unprotected(source: io::Error) -> AppError {
    AppError::Unprotected { source }
}

impl Session {
    pub fn new(folder: PathBuf) -> Self {
        let files =
            Folder::open(folder).map(|folder| Files { folder, texts: HashMap::new(), is_current: false });
        Self(Mutex::new(files.map_err(|error| error.to_string())))
    }

    fn lock(&self) -> MutexGuard<'_, Result<Files, String>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn with_files<T>(&self, action: impl FnOnce(&mut Files) -> io::Result<T>) -> Result<T, AppError> {
        match &mut *self.lock() {
            Ok(files) => action(files).map_err(unprotected),
            Err(reason) => Err(unprotected(io::Error::other(reason.clone()))),
        }
    }

    /// Opens what was open when the app or the page stopped. The page has nothing open yet.
    pub fn start(&self, documents: &Documents) -> Start {
        documents.close_all();
        let (mut tabs, mut failed, mut active) = (Vec::new(), Vec::new(), 0);
        let restored = self.with_files(|files| {
            files.texts.clear();
            files.is_current = false;
            let list = match files.folder.read_list::<List>() {
                Ok(list) => list.unwrap_or_default(),
                Err(_) => {
                    failed.push(AppError::DamagedSession { kept_at: files.folder.set_aside(None)? });
                    List::default()
                }
            };
            for (index, ListedTab { document, draft }) in list.tabs.into_iter().enumerate() {
                let mut text = None;
                if let Some((draft, _)) = &draft {
                    match files.folder.read_text(draft) {
                        Ok(found) => text = Some(found),
                        Err(_) => failed.push(AppError::DamagedDraft {
                            name: document.name().to_owned(),
                            kept_at: files.folder.set_aside(Some(draft.number))?,
                        }),
                    }
                }
                let draft = draft.filter(|_| text.is_some());
                let (document, has_file_text) = match documents.restore(document, text) {
                    Ok(restored) => {
                        failed.extend(restored.problem);
                        (restored.info, restored.has_file_text)
                    }
                    Err(error) => {
                        failed.push(error);
                        continue;
                    }
                };
                if index == list.active {
                    active = tabs.len();
                }
                let line_ending = draft.as_ref().map(|(_, line_ending)| *line_ending);
                if let Some((draft, _)) = draft {
                    files.texts.insert(document.id, Texts { writing: None, complete: Some(draft) });
                }
                tabs.push(RestoredTab { document, has_file_text, draft: line_ending });
            }
            Ok(())
        });
        let can_recover = restored.is_ok();
        failed.extend(restored.err());
        let empty = documents.create("Untitled".to_owned());
        Start { empty, tabs, active, failed, can_recover, backups: documents.interrupted_saves() }
    }

    /// One piece of an unsaved text. It counts only once it is complete and in the list.
    fn save_draft(&self, id: u32, offset: u64, is_last: bool, piece: &[u8]) -> Result<(), AppError> {
        self.with_files(|Files { folder, texts, .. }| {
            let texts = texts.entry(id).or_default();
            if offset == 0 {
                texts.writing = Some(folder.new_text()?);
            }
            let Some(writer) = &mut texts.writing else {
                return Err(io::Error::other("the start of the text is missing"));
            };
            writer.append(offset, piece)?;
            if is_last && let Some(writer) = texts.writing.take() {
                texts.complete = Some(writer.finish()?);
            }
            Ok(())
        })
    }

    /// Writes down which tabs are open, and deletes the texts that are not needed any more.
    fn save_list(&self, documents: &Documents, open: &[OpenTab], active: u32) -> Result<(), AppError> {
        self.with_files(|Files { folder, texts, is_current }| {
            let mut list = List::default();
            for tab in open {
                let draft = match (tab.draft, texts.get_mut(&tab.id)) {
                    (None, None) => None,
                    (None, Some(texts)) => {
                        texts.complete = None;
                        None
                    }
                    (Some(line_ending), texts) => {
                        // Stops here, so the old list and its texts stay.
                        let complete = texts.and_then(|texts| texts.complete.clone());
                        let draft = complete.ok_or_else(|| io::Error::other("an unsaved text is missing"))?;
                        Some((draft, line_ending))
                    }
                };
                let Ok(document) = documents.saved(tab.id) else { continue };
                if draft.is_none() && !document.has_file() {
                    continue;
                }
                if tab.id == active {
                    list.active = list.tabs.len();
                }
                list.tabs.push(ListedTab { document, draft });
            }
            texts.retain(|id, it| documents.is_open(*id) && (it.writing.is_some() || it.complete.is_some()));
            let numbers = texts.values().flat_map(|it| {
                [it.writing.as_ref().map(|it| it.number), it.complete.as_ref().map(|it| it.number)]
            });
            folder.write_list(&list, &numbers.flatten().collect())?;
            *is_current = true;
            Ok(())
        })
    }

    /// The user is done with everything that is open. Nothing is written after this.
    pub fn clear(&self) {
        let mut files = self.lock();
        if let Ok(Files { folder, is_current: true, .. }) = &mut *files
            && let Err(error) = folder.write_list(&List::default(), &Default::default())
        {
            eprintln!("The recovery files could not be cleared: {error}");
        }
        *files = Err("Quillrack is closing".to_owned());
    }

    /// The app ends without the page, for example because Windows shuts down. Unsaved text stays.
    pub fn end(&self) {
        let has_unsaved = self.lock().as_ref().is_ok_and(|files| !files.texts.is_empty());
        if !has_unsaved {
            self.clear();
        }
    }
}

#[tauri::command(async)]
pub fn start(documents: State<'_, Documents>, session: State<'_, Session>) -> Start {
    session.start(&documents)
}

/// Hands over the unsaved text of a restored tab once, as UTF-8.
#[tauri::command(async)]
pub fn read_draft(id: u32, documents: State<'_, Documents>) -> Result<Response, AppError> {
    documents.take_draft(id).map(|text| Response::new(text.into_bytes()))
}

/// The body is a piece of the raw text. The headers say which document it belongs to, where in the
/// text it goes, and if it is the last one.
#[tauri::command(async)]
pub fn save_draft(request: Request<'_>, session: State<'_, Session>) -> Result<(), AppError> {
    let header = |name| request.headers().get(name).and_then(|value| value.to_str().ok()?.parse().ok());
    let (Some(id), Some(offset), InvokeBody::Raw(piece)) =
        (header("document-id"), header("draft-offset"), request.body())
    else {
        return Err(AppError::InvalidText);
    };
    let id = u32::try_from(id).map_err(|_| AppError::InvalidText)?;
    session.save_draft(id, offset, request.headers().contains_key("draft-last"), piece)
}

#[tauri::command(async)]
pub fn save_session(
    tabs: Vec<OpenTab>,
    active: u32,
    documents: State<'_, Documents>,
    session: State<'_, Session>,
) -> Result<(), AppError> {
    session.save_list(&documents, &tabs, active)
}

#[cfg(test)]
mod tests {
    use std::{fs, path::Path};

    use super::*;
    use crate::shared::file_access;

    /// The app from its start until it is dropped, which stops it like a crash.
    struct App {
        documents: Documents,
        session: Session,
    }

    impl App {
        fn start(dir: &Path) -> (Self, Start) {
            let documents = Documents::new(file_access::platform(dir.join("backups")));
            let session = Session::new(dir.join("session"));
            let start = session.start(&documents);
            (Self { documents, session }, start)
        }

        /// What the page does when text was typed.
        fn keep(&self, id: u32, text: &str) {
            self.session.save_draft(id, 0, true, text.as_bytes()).unwrap();
        }

        fn list(&self, tabs: &[(u32, bool)], active: u32) {
            let open =
                |&(id, has_draft): &(u32, bool)| OpenTab { id, draft: has_draft.then_some(LineEnding::Lf) };
            let open: Vec<_> = tabs.iter().map(open).collect();
            self.session.save_list(&self.documents, &open, active).unwrap();
        }
    }

    fn texts(dir: &Path) -> usize {
        let names = fs::read_dir(dir.join("session")).unwrap().map(|entry| entry.unwrap().file_name());
        names.filter(|name| name.to_str().unwrap().ends_with(".txt")).count()
    }

    #[test]
    fn a_crash_brings_back_every_tab_in_order_with_its_text() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.txt");
        fs::write(&path, "on disk").unwrap();

        let (app, start) = App::start(dir.path());
        assert!(start.tabs.is_empty() && start.failed.is_empty() && start.can_recover);
        let file = app.documents.open(&path).unwrap().id;
        let new = app.documents.create("Untitled 2".into()).id;
        app.keep(new, "old");
        app.keep(new, "typed");
        // The first tab is empty and new, so it does not come back.
        app.list(&[(start.empty.id, false), (new, true), (file, false)], file);
        assert_eq!(texts(dir.path()), 1);
        drop(app);

        for _ in 0..2 {
            let (app, start) = App::start(dir.path());
            let names: Vec<_> = start.tabs.iter().map(|tab| tab.document.name.as_str()).collect();
            assert_eq!((names, start.active), (vec!["Untitled 2", "file.txt"], 1));
            assert_eq!(app.documents.take_draft(start.tabs[0].document.id).unwrap(), "typed");
            assert_eq!(app.documents.take_text(start.tabs[1].document.id).unwrap(), "on disk");
            // Ending before the page has taken over must not lose anything either.
            app.session.end();
            app.session.clear();
        }
    }

    #[test]
    fn text_is_deleted_when_the_tab_is_saved_or_closed() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = App::start(dir.path());
        let [a, b] = ["a", "b"].map(|name| app.documents.create(name.into()).id);
        app.keep(a, "a");
        app.keep(b, "b");
        app.list(&[(a, true), (b, true)], a);
        assert_eq!(texts(dir.path()), 2);
        app.documents.close(a);
        app.list(&[(b, true)], b);
        assert_eq!(texts(dir.path()), 1);
        app.list(&[(b, false)], b);
        assert_eq!(texts(dir.path()), 0);
    }

    #[test]
    fn unsaved_text_survives_a_shutdown_and_only_quitting_discards_it() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = App::start(dir.path());
        let id = app.documents.create("a".into()).id;
        app.keep(id, "a");
        app.list(&[(id, true)], id);
        app.session.end();
        drop(app);

        let (app, start) = App::start(dir.path());
        assert_eq!(start.tabs.len(), 1);
        let id = start.tabs[0].document.id;
        app.list(&[(id, true)], id);
        app.session.clear();
        // The page may still be busy.
        assert!(app.session.save_draft(id, 0, true, b"late").is_err());
        assert_eq!(texts(dir.path()), 0);
        drop(app);
        assert!(App::start(dir.path()).1.tabs.is_empty());
    }

    #[test]
    fn a_text_that_is_not_complete_does_not_replace_the_last_one() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = App::start(dir.path());
        let id = app.documents.create("a".into()).id;
        // Nothing is listed, and nothing deleted, if the page thinks there is a text and there is none.
        assert!(
            app.session
                .save_list(&app.documents, &[OpenTab { id, draft: Some(LineEnding::Lf) }], id)
                .is_err()
        );
        app.keep(id, "complete");
        app.session.save_draft(id, 0, false, b"half").unwrap();
        app.list(&[(id, true)], id);
        // A list must not delete what is still being written.
        app.session.save_draft(id, 4, false, b"way").unwrap();
        drop(app);

        let (app, start) = App::start(dir.path());
        assert_eq!(app.documents.take_draft(start.tabs[0].document.id).unwrap(), "complete");
    }

    #[test]
    fn a_damaged_text_does_not_stop_the_others() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.txt");
        fs::write(&path, "on disk").unwrap();
        let (app, _) = App::start(dir.path());
        let ids = [app.documents.open(&path).unwrap().id, app.documents.create("b".into()).id];
        ids.iter().for_each(|&id| app.keep(id, "text"));
        app.list(&ids.map(|id| (id, true)), ids[1]);
        drop(app);
        fs::write(dir.path().join("session/1.txt"), "tex").unwrap();

        let (_app, start) = App::start(dir.path());
        assert!(matches!(&start.failed[..], [AppError::DamagedDraft { name, .. }] if name == "file.txt"));
        assert_eq!((start.tabs[0].draft, start.tabs[1].draft), (None, Some(LineEnding::Lf)));
        assert_eq!((start.active, start.can_recover), (1, true));
    }

    #[test]
    fn a_second_app_still_works_but_says_that_it_cannot_recover() {
        let dir = tempfile::tempdir().unwrap();
        let (first, _) = App::start(dir.path());
        let id = first.documents.create("a".into()).id;
        first.keep(id, "a");
        first.list(&[(id, true)], id);

        let (second, start) = App::start(dir.path());
        assert!(!start.can_recover && start.tabs.is_empty());
        assert!(start.failed[0].to_string().contains("another Quillrack is running"));
        second.session.clear();
        assert_eq!(texts(dir.path()), 1);
    }
}
