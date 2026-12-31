//! Brings the open tabs and unsaved text back at the next start, also after a crash. See
//! docs/decisions/0009-recovery.md and 0010-session.md.
//!
//! The page says when something changed, and sends unsaved text in pieces. Nothing here ever writes
//! to the user's own files.

mod folder;

use std::{
    collections::{HashMap, HashSet},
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
    files::{DocumentInfo, Documents, LineEnding, NewFile, Restored, SavedDocument, Unsaved},
};

#[derive(Default, Serialize, Deserialize)]
struct List {
    active: usize,
    tabs: Vec<ListedTab>,
    /// The app ended with everything written down, so nothing can be missing.
    #[serde(default)]
    complete: bool,
}

#[derive(Serialize, Deserialize)]
struct ListedTab {
    document: SavedDocument,
    /// Unsaved text, and how its lines end.
    draft: Option<(Draft, LineEnding)>,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    place: Place,
    /// The language that the user picked. Only the page knows what it means.
    #[serde(default)]
    language: Option<String>,
}

/// Where the user was in a text, in the units of the editor. Only the page knows what they mean.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct Place {
    anchor: u32,
    head: u32,
    /// The first line that was visible.
    top: u32,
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
    /// The list that the page wrote last. Before it has written one, the files may hold unsaved text
    /// that nobody has seen, so they must not be cleared.
    list: Option<List>,
}

impl Files {
    /// Every text that is still needed.
    fn numbers(&self) -> HashSet<u64> {
        let numbers = self.texts.values().flat_map(|it| {
            [it.writing.as_ref().map(|it| it.number), it.complete.as_ref().map(|it| it.number)]
        });
        numbers.flatten().collect()
    }
}

/// Holds the reason instead if the files cannot be used.
pub struct Session(Mutex<Result<Files, String>>);

/// What the page tells about each tab, in their order.
#[derive(Deserialize)]
pub struct OpenTab {
    id: u32,
    /// How the lines of the text it sent last end. `None` if nothing is unsaved.
    draft: Option<LineEnding>,
    pinned: bool,
    place: Place,
    language: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartTab {
    document: DocumentInfo,
    /// `load_document` has to come before anything else.
    is_waiting: bool,
    /// If it has unsaved text, this is how its lines end.
    draft: Option<LineEnding>,
    pinned: bool,
    place: Place,
    language: Option<String>,
}

/// Everything the page needs when it starts.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Start {
    /// Never empty.
    tabs: Vec<StartTab>,
    /// Which of `tabs` to show.
    active: usize,
    failed: Vec<AppError>,
    /// The last seconds before the end may be missing, for example after a crash.
    is_cut_off: bool,
    /// Whether unsaved text can be kept from now on.
    can_recover: bool,
    /// Copies of files whose save was cut off, for example by a power cut.
    backups: Vec<PathBuf>,
}

/// A document that was waiting.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Loaded {
    document: DocumentInfo,
    /// Whether `read_document` has the text on disk.
    has_file_text: bool,
    /// Whether `read_draft` has unsaved text.
    has_draft: bool,
    /// Something the user has to know about it.
    problem: Option<AppError>,
}

fn unprotected(source: io::Error) -> AppError {
    AppError::Unprotected { source }
}

impl Session {
    pub fn new(folder: PathBuf) -> Self {
        let files = Folder::open(folder).map(|folder| Files { folder, texts: HashMap::new(), list: None });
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

    /// Lists what was open when the app or the page stopped. The page has nothing open yet. No file is
    /// read here, so that many tabs start as fast as one.
    pub fn start(&self, documents: &Documents, new_file: &NewFile) -> Start {
        documents.close_all();
        let (mut tabs, mut failed) = (Vec::new(), Vec::new());
        let restored = self.with_files(|files| {
            files.texts.clear();
            files.list = None;
            let list = match files.folder.read_list::<List>() {
                Ok(list) => list.unwrap_or_default(),
                Err(_) => {
                    failed.push(AppError::DamagedSession { kept_at: files.folder.set_aside(None)? });
                    List::default()
                }
            };
            for ListedTab { document, draft, pinned, place, language } in list.tabs {
                let document = documents.expect(document);
                let line_ending = draft.as_ref().map(|(_, line_ending)| *line_ending);
                if let Some((draft, _)) = draft {
                    files.texts.insert(document.id, Texts { writing: None, complete: Some(draft) });
                }
                tabs.push(StartTab {
                    document,
                    is_waiting: true,
                    draft: line_ending,
                    pinned,
                    place,
                    language,
                });
            }
            Ok((list.active, !list.complete))
        });
        let can_recover = restored.is_ok();
        let (active, is_cut_off) = restored.unwrap_or_else(|error| {
            failed.push(error);
            (0, false)
        });
        if tabs.is_empty() {
            let document = new_file.create("Untitled".to_owned(), documents);
            tabs.push(StartTab {
                document,
                is_waiting: false,
                draft: None,
                pinned: false,
                place: Place::default(),
                language: None,
            });
        }
        let active = active.min(tabs.len() - 1);
        Start { tabs, active, failed, is_cut_off, can_recover, backups: documents.interrupted_saves() }
    }

    /// Reads a document that is waiting. `has_text` says that the page has its unsaved text already, and
    /// only tries again to read the file.
    fn load(&self, documents: &Documents, id: u32, has_text: bool) -> Result<Loaded, AppError> {
        let mut damaged = None;
        let unsaved = if has_text {
            Unsaved::InEditor
        } else {
            self.with_files(|Files { folder, texts, .. }| {
                let Some(draft) = texts.get(&id).and_then(|it| it.complete.as_ref()) else {
                    return Ok(Unsaved::None);
                };
                Ok(folder.read_text(draft).map_or_else(
                    |_| {
                        damaged = Some(draft.number);
                        Unsaved::None
                    },
                    Unsaved::Text,
                ))
            })?
        };
        let has_draft = matches!(unsaved, Unsaved::Text(_));
        // If this fails, the page still lists the text as unsaved, so a damaged one has to stay until then.
        let Restored { info: document, has_file_text, mut problem } = documents.load(id, unsaved)?;
        if let Some(number) = damaged {
            let set_aside = self.with_files(|Files { folder, texts, .. }| {
                texts.remove(&id);
                folder.set_aside(Some(number))
            });
            let name = document.name.clone();
            problem = Some(
                set_aside.map_or_else(|error| error, |kept_at| AppError::DamagedDraft { name, kept_at }),
            );
        }
        Ok(Loaded { document, has_file_text, has_draft, problem })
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
        self.with_files(|files| {
            let mut list = List::default();
            for tab in open {
                let draft = match (tab.draft, files.texts.get_mut(&tab.id)) {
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
                list.tabs.push(ListedTab {
                    document,
                    draft,
                    pinned: tab.pinned,
                    place: tab.place,
                    language: tab.language.clone(),
                });
            }
            files
                .texts
                .retain(|id, it| documents.is_open(*id) && (it.writing.is_some() || it.complete.is_some()));
            files.folder.write_list(&list, &files.numbers())?;
            files.list = Some(list);
            Ok(())
        })
    }

    /// The user discarded what is unsaved. Nothing is written after this.
    pub fn clear(&self) {
        self.close(|_| List::default(), |_| HashSet::new());
    }

    /// The app ends, and the page has written down everything. Nothing is written after this.
    pub fn end(&self) {
        self.close(|list| List { complete: true, ..list }, Files::numbers);
    }

    fn close(&self, last: impl FnOnce(List) -> List, keep: impl FnOnce(&Files) -> HashSet<u64>) {
        let mut files = self.lock();
        if let Ok(files) = &mut *files
            && let Some(list) = files.list.take()
        {
            let keep = keep(files);
            if let Err(error) = files.folder.write_list(&last(list), &keep) {
                eprintln!("The recovery files could not be completed: {error}");
            }
        }
        *files = Err("Quillrack is closing".to_owned());
    }
}

/// `new_file` is for the empty document that opens if there is nothing else.
#[tauri::command(async)]
pub fn start(new_file: NewFile, documents: State<'_, Documents>, session: State<'_, Session>) -> Start {
    session.start(&documents, &new_file)
}

/// Reads a document that is waiting since the start. If this fails, it can be tried again.
#[tauri::command(async)]
pub fn load_document(
    id: u32,
    has_text: bool,
    documents: State<'_, Documents>,
    session: State<'_, Session>,
) -> Result<Loaded, AppError> {
    session.load(&documents, id, has_text)
}

/// Hands over the unsaved text of a loaded document once, as UTF-8.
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
            let start = session.start(&documents, &NewFile::default());
            (Self { documents, session }, start)
        }

        /// What the page does when text was typed.
        fn keep(&self, id: u32, text: &str) {
            self.session.save_draft(id, 0, true, text.as_bytes()).unwrap();
        }

        fn list(&self, tabs: &[(u32, bool)], active: u32) {
            let open: Vec<_> = tabs.iter().map(|&(id, has_draft)| tab(id, has_draft)).collect();
            self.session.save_list(&self.documents, &open, active).unwrap();
        }
    }

    fn tab(id: u32, has_draft: bool) -> OpenTab {
        OpenTab {
            id,
            draft: has_draft.then_some(LineEnding::Lf),
            pinned: false,
            place: Place::default(),
            language: None,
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
        assert!(start.failed.is_empty() && start.can_recover);
        assert!(matches!(&start.tabs[..], [StartTab { is_waiting: false, document, .. }] if document.is_new));
        let file = app.documents.open(&path).unwrap().id;
        let new = app.documents.create_plain("Untitled 2").id;
        app.keep(new, "old");
        app.keep(new, "typed");
        // The first tab is empty and new, so it does not come back.
        app.list(&[(start.tabs[0].document.id, false), (new, true), (file, false)], file);
        assert_eq!(texts(dir.path()), 1);
        drop(app);

        for _ in 0..2 {
            let (app, start) = App::start(dir.path());
            let names: Vec<_> = start.tabs.iter().map(|tab| tab.document.name.as_str()).collect();
            assert_eq!((names, start.active), (vec!["Untitled 2", "file.txt"], 1));
            assert!(start.is_cut_off);
            let [new, file] = [0, 1].map(|index| start.tabs[index].document.id);
            let loaded = app.session.load(&app.documents, new, false).unwrap();
            assert!(loaded.has_draft && !loaded.has_file_text && loaded.document.is_new);
            assert_eq!(app.documents.take_draft(new).unwrap(), "typed");
            let loaded = app.session.load(&app.documents, file, false).unwrap();
            assert!(!loaded.has_draft && loaded.has_file_text);
            assert_eq!(app.documents.take_text(file).unwrap(), "on disk");
            // Ending before the page has taken over must not lose anything either.
            app.session.end();
            app.session.clear();
        }
    }

    #[test]
    fn everything_comes_back_after_quitting_even_if_a_tab_was_never_looked_at() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.txt");
        fs::write(&path, "on disk").unwrap();
        let place = Place { anchor: 1, head: 4, top: 2 };
        let (app, _) = App::start(dir.path());
        let ids = [app.documents.open(&path).unwrap().id, app.documents.create_plain("new").id];
        app.keep(ids[1], "typed");
        let mut open = [tab(ids[0], false), tab(ids[1], true)];
        (open[0].pinned, open[0].place, open[0].language) = (true, place, Some("yaml".to_owned()));
        app.session.save_list(&app.documents, &open, ids[1]).unwrap();
        app.session.end();
        // The page may still be busy.
        assert!(app.session.save_draft(ids[1], 0, true, b"late").is_err());
        drop(app);
        fs::remove_file(&path).unwrap();

        for _ in 0..3 {
            let (app, start) = App::start(dir.path());
            assert!(!start.is_cut_off && start.failed.is_empty());
            let [file, new] = &start.tabs[..] else { panic!("{} tabs", start.tabs.len()) };
            assert_eq!((file.pinned, file.place, file.draft), (true, place, None));
            assert_eq!((new.pinned, new.draft, start.active), (false, Some(LineEnding::Lf), 1));
            assert_eq!((file.language.as_deref(), &new.language), (Some("yaml"), &None));
            let mut open = [tab(file.document.id, false), tab(new.document.id, true)];
            (open[0].pinned, open[0].place, open[0].language) =
                (file.pinned, file.place, file.language.clone());
            app.session.save_list(&app.documents, &open, new.document.id).unwrap();
            app.session.end();
        }
        let (app, start) = App::start(dir.path());
        app.session.load(&app.documents, start.tabs[1].document.id, false).unwrap();
        assert_eq!(app.documents.take_draft(start.tabs[1].document.id).unwrap(), "typed");
    }

    #[test]
    fn a_list_from_before_there_were_pins_still_works() {
        let old =
            r#"{"active":0,"tabs":[{"document":{"name":"a","charset":null,"file":null},"draft":null}]}"#;
        let list: List = serde_json::from_str(old).unwrap();
        assert!(!list.complete && !list.tabs[0].pinned && list.tabs[0].place == Place::default());
    }

    #[test]
    fn text_is_deleted_when_the_tab_is_saved_or_closed() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = App::start(dir.path());
        let [a, b] = ["a", "b"].map(|name| app.documents.create_plain(name).id);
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
    fn only_discarding_deletes_unsaved_text() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = App::start(dir.path());
        let id = app.documents.create_plain("a").id;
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
        let (_app, start) = App::start(dir.path());
        assert!(matches!(&start.tabs[..], [tab] if !tab.is_waiting && tab.draft.is_none()));
    }

    #[test]
    fn a_text_that_is_not_complete_does_not_replace_the_last_one() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = App::start(dir.path());
        let id = app.documents.create_plain("a").id;
        // Nothing is listed, and nothing deleted, if the page thinks there is a text and there is none.
        assert!(app.session.save_list(&app.documents, &[tab(id, true)], id).is_err());
        app.keep(id, "complete");
        app.session.save_draft(id, 0, false, b"half").unwrap();
        app.list(&[(id, true)], id);
        // A list must not delete what is still being written.
        app.session.save_draft(id, 4, false, b"way").unwrap();
        drop(app);

        let (app, start) = App::start(dir.path());
        app.session.load(&app.documents, start.tabs[0].document.id, false).unwrap();
        assert_eq!(app.documents.take_draft(start.tabs[0].document.id).unwrap(), "complete");
    }

    #[test]
    fn a_damaged_text_does_not_stop_the_others() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.txt");
        fs::write(&path, "on disk").unwrap();
        let (app, _) = App::start(dir.path());
        let ids = [app.documents.open(&path).unwrap().id, app.documents.create_plain("b").id];
        ids.iter().for_each(|&id| app.keep(id, "text"));
        app.list(&ids.map(|id| (id, true)), ids[1]);
        drop(app);
        fs::write(dir.path().join("session/1.txt"), "tex").unwrap();

        let (app, start) = App::start(dir.path());
        assert!(start.failed.is_empty() && start.can_recover && start.active == 1);
        let [first, second] = [0, 1]
            .map(|index| app.session.load(&app.documents, start.tabs[index].document.id, false).unwrap());
        let Some(AppError::DamagedDraft { name, kept_at }) = first.problem else {
            panic!("{:?}", first.problem)
        };
        assert_eq!((name.as_str(), fs::read(kept_at.join("1.txt")).unwrap()), ("file.txt", b"tex".to_vec()));
        assert!(!first.has_draft && first.has_file_text);
        assert!(second.has_draft && second.problem.is_none());
    }

    #[test]
    fn a_damaged_text_of_a_missing_file_does_not_stop_the_others() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.txt");
        fs::write(&path, "on disk").unwrap();
        let (app, _) = App::start(dir.path());
        let ids = [app.documents.open(&path).unwrap().id, app.documents.create_plain("b").id];
        ids.iter().for_each(|&id| app.keep(id, "text"));
        app.list(&ids.map(|id| (id, true)), ids[1]);
        drop(app);
        fs::write(dir.path().join("session/1.txt"), "tex").unwrap();
        fs::remove_file(&path).unwrap();

        let (app, start) = App::start(dir.path());
        let ids = [0, 1].map(|index| start.tabs[index].document.id);
        assert!(app.session.load(&app.documents, ids[0], false).is_err());
        // The page still counts it as unsaved, and everything else has to be written down.
        app.keep(ids[1], "more text");
        app.list(&ids.map(|id| (id, true)), ids[1]);

        fs::write(&path, "back").unwrap();
        let first = app.session.load(&app.documents, ids[0], false).unwrap();
        assert!(matches!(first.problem, Some(AppError::DamagedDraft { .. })));
        assert!(!first.has_draft && first.has_file_text);
        app.list(&[(ids[0], false), (ids[1], true)], ids[1]);
        assert_eq!(texts(dir.path()), 1);
    }

    #[test]
    fn a_second_app_still_works_but_says_that_it_cannot_recover() {
        let dir = tempfile::tempdir().unwrap();
        let (first, _) = App::start(dir.path());
        let id = first.documents.create_plain("a").id;
        first.keep(id, "a");
        first.list(&[(id, true)], id);

        let (second, start) = App::start(dir.path());
        assert!(!start.can_recover && !start.is_cut_off && !start.tabs[0].is_waiting);
        assert!(start.failed[0].to_string().contains("another Quillrack is running"));
        second.session.clear();
        assert_eq!(texts(dir.path()), 1);
    }
}
