//! What was used last: files for the menu, and commands for the palette. Both come back after a restart.

use std::{
    fs,
    io::{self, Write},
    path::PathBuf,
    sync::{Mutex, MutexGuard, PoisonError},
};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::{
    error::AppError,
    files::{DocumentInfo, Documents, SavedDocument},
};

/// A longer menu would be slower to read than the open dialog.
const MAX_FILES: usize = 15;
const MAX_COMMANDS: usize = 20;

#[derive(Serialize, Deserialize)]
struct RecentFile {
    /// Counts from the start of the app, so that the page can say which one it means.
    #[serde(skip)]
    id: u32,
    document: SavedDocument,
}

/// The last one comes first in both.
#[derive(Default, Serialize, Deserialize)]
struct Lists {
    #[serde(default)]
    files: Vec<RecentFile>,
    #[serde(default)]
    commands: Vec<String>,
}

struct Kept {
    lists: Lists,
    last_id: u32,
}

pub struct Recent {
    path: PathBuf,
    kept: Mutex<Kept>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct ShownFile {
    id: u32,
    name: String,
    folder: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Shown {
    files: Vec<ShownFile>,
    commands: Vec<String>,
}

impl Recent {
    /// Starts with empty lists if the file cannot be read. They are only there for convenience.
    pub fn new(path: PathBuf) -> Self {
        let lists: Option<Lists> = fs::read(&path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
        let mut kept = Kept { lists: lists.unwrap_or_default(), last_id: 0 };
        for file in &mut kept.lists.files {
            kept.last_id += 1;
            file.id = kept.last_id;
        }
        Self { path, kept: Mutex::new(kept) }
    }

    fn lock(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn change(&self, change: impl FnOnce(&mut Kept)) {
        let mut kept = self.lock();
        change(&mut kept);
        if let Err(error) = self.write(&kept.lists) {
            eprintln!("The recent files could not be written down: {error}");
        }
    }

    /// As one step, and readable only for this user.
    fn write(&self, lists: &Lists) -> io::Result<()> {
        let folder = self.path.parent().ok_or(io::ErrorKind::InvalidFilename)?;
        fs::create_dir_all(folder)?;
        let mut file = tempfile::Builder::new().prefix("recent-").tempfile_in(folder)?;
        file.write_all(&serde_json::to_vec(lists)?)?;
        file.persist(&self.path).map(drop).map_err(|error| error.error)
    }

    /// Puts open documents at the top, the last one first. Leaves out those without a file.
    pub fn add(&self, documents: &Documents, ids: impl IntoIterator<Item = u32>) {
        let saved = ids.into_iter().filter_map(|id| documents.saved(id).ok());
        let opened: Vec<_> = saved.filter(SavedDocument::has_file).collect();
        if opened.is_empty() {
            return;
        }
        self.change(|Kept { lists: Lists { files, .. }, last_id }| {
            for document in opened {
                let before = files.iter().position(|file| file.document.is_same_file(&document));
                // Keeps its ID, because a menu that is open right now still has it.
                let id = before.map_or_else(
                    || {
                        *last_id += 1;
                        *last_id
                    },
                    |index| files.remove(index).id,
                );
                files.insert(0, RecentFile { id, document });
            }
            files.truncate(MAX_FILES);
        });
    }

    /// Opens a file from the list. One that was deleted leaves the list, but not if its folder is gone too,
    /// because then maybe only its drive is not connected.
    fn open(&self, documents: &Documents, id: u32) -> Result<DocumentInfo, AppError> {
        let find = |kept: &Kept| Some(kept.lists.files.iter().find(|file| file.id == id)?.document.clone());
        // Without the lock after this, because a share can take long to answer.
        let document = find(&self.lock()).ok_or(AppError::NotOpen)?;
        match documents.open_again(&document) {
            Ok(info) => {
                self.add(documents, [info.id]);
                // On a Mac, a file that was moved is found, and is another one in the list now.
                if self.lock().lists.files.first().is_some_and(|file| file.id != id) {
                    self.change(|kept| kept.lists.files.retain(|file| file.id != id));
                }
                Ok(info)
            }
            Err(AppError::Open { name, source })
                if source.kind() == io::ErrorKind::NotFound && documents.has_folder(&document) =>
            {
                self.change(|kept| kept.lists.files.retain(|file| file.id != id));
                Err(AppError::NotRecent { name })
            }
            Err(error) => Err(error),
        }
    }

    fn shown(&self) -> Shown {
        let Kept { lists, .. } = &*self.lock();
        let files = lists.files.iter().map(|RecentFile { id, document }| ShownFile {
            id: *id,
            name: document.name().to_owned(),
            folder: document.folder(),
        });
        Shown { files: files.collect(), commands: lists.commands.clone() }
    }

    fn note_command(&self, id: String) {
        self.change(|Kept { lists: Lists { commands, .. }, .. }| {
            commands.retain(|other| *other != id);
            commands.insert(0, id);
            commands.truncate(MAX_COMMANDS);
        });
    }
}

#[tauri::command]
pub fn read_recent(recent: State<'_, Recent>) -> Shown {
    recent.shown()
}

#[tauri::command(async)]
pub fn open_recent(
    id: u32,
    recent: State<'_, Recent>,
    documents: State<'_, Documents>,
) -> Result<DocumentInfo, AppError> {
    recent.open(&documents, id)
}

#[tauri::command(async)]
pub fn clear_recent_files(recent: State<'_, Recent>) {
    recent.change(|kept| kept.lists.files.clear());
}

/// Remembers a command that was picked in the palette. Only the page knows what the ID means.
#[tauri::command(async)]
pub fn note_command(id: String, recent: State<'_, Recent>) {
    recent.note_command(id);
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;
    use crate::shared::file_access;

    /// The app from one start to the next.
    fn start(dir: &Path) -> (Documents, Recent) {
        let documents = Documents::new(file_access::platform(dir.join("backups")));
        (documents, Recent::new(dir.join("data").join("recent.json")))
    }

    fn open(dir: &Path, documents: &Documents, recent: &Recent, name: &str) -> u32 {
        let path = dir.join(name);
        if !path.exists() {
            fs::write(&path, name).unwrap();
        }
        let id = documents.open(&path).unwrap().id;
        recent.add(documents, [id]);
        id
    }

    fn names(recent: &Recent) -> Vec<String> {
        recent.shown().files.into_iter().map(|file| file.name).collect()
    }

    #[test]
    fn the_file_opened_last_comes_first_and_only_once() {
        let dir = tempfile::tempdir().unwrap();
        let (documents, recent) = start(dir.path());
        for name in ["a", "b", "c", "a"] {
            open(dir.path(), &documents, &recent, name);
        }
        assert_eq!(names(&recent), ["a", "c", "b"]);
        assert_eq!(recent.shown().files[0].folder, dir.path().display().to_string());

        for number in 0..MAX_FILES {
            open(dir.path(), &documents, &recent, &format!("n{number}"));
        }
        assert_eq!(names(&recent).len(), MAX_FILES);
        assert_eq!(names(&recent)[0], format!("n{}", MAX_FILES - 1));
    }

    #[test]
    fn files_and_commands_come_back_after_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let (documents, recent) = start(dir.path());
        open(dir.path(), &documents, &recent, "a.txt");
        open(dir.path(), &documents, &recent, "b.txt");
        for command in ["x", "y", "x"] {
            recent.note_command(command.to_owned());
        }

        let (documents, recent) = start(dir.path());
        assert_eq!(names(&recent), ["b.txt", "a.txt"]);
        assert_eq!(recent.shown().commands, ["x", "y"]);
        let last = recent.shown().files[1].id;
        let info = recent.open(&documents, last).unwrap();
        assert_eq!(documents.take_text(info.id).unwrap(), "a.txt");
        assert_eq!(names(&recent), ["a.txt", "b.txt"]);
        assert_eq!(recent.shown().files[0].id, last);
        // Only the files are cleared, and that lasts.
        recent.change(|kept| kept.lists.files.clear());
        let (_, recent) = start(dir.path());
        assert_eq!(recent.shown(), Shown { files: vec![], commands: vec!["x".to_owned(), "y".to_owned()] });
    }

    #[test]
    fn a_file_that_is_open_already_is_not_opened_twice() {
        let dir = tempfile::tempdir().unwrap();
        let (documents, recent) = start(dir.path());
        let id = open(dir.path(), &documents, &recent, "a.txt");
        let shown = recent.shown().files[0].id;
        assert_eq!(recent.open(&documents, shown).unwrap().id, id);
        assert_eq!(names(&recent), ["a.txt"]);
    }

    #[test]
    fn a_deleted_file_leaves_the_list_but_not_if_its_drive_may_be_missing() {
        let dir = tempfile::tempdir().unwrap();
        let (documents, recent) = start(dir.path());
        fs::create_dir(dir.path().join("drive")).unwrap();
        open(dir.path(), &documents, &recent, "drive/far.txt");
        open(dir.path(), &documents, &recent, "gone.txt");
        documents.close_all();
        fs::remove_file(dir.path().join("gone.txt")).unwrap();
        fs::remove_dir_all(dir.path().join("drive")).unwrap();

        let ids: Vec<_> = recent.shown().files.into_iter().map(|file| file.id).collect();
        assert!(
            matches!(recent.open(&documents, ids[0]), Err(AppError::NotRecent { name }) if name == "gone.txt")
        );
        assert!(
            matches!(recent.open(&documents, ids[1]), Err(AppError::Open { name, .. }) if name == "far.txt")
        );
        assert_eq!(names(&recent), ["far.txt"]);
        assert!(matches!(recent.open(&documents, ids[0]), Err(AppError::NotOpen)));
    }

    #[test]
    fn new_files_and_texts_of_the_app_are_not_in_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let (documents, recent) = start(dir.path());
        let new = documents.create_plain("Untitled").id;
        recent.add(&documents, [new, documents.open_built_in("Licenses", "text").id]);
        assert_eq!(names(&recent), [""; 0]);
        // Once it has a file, it is.
        let bytes = documents.encode(new, b"text").unwrap();
        documents.save_as(new, &dir.path().join("named.txt"), &bytes).unwrap();
        recent.add(&documents, [new]);
        assert_eq!(names(&recent), ["named.txt"]);
    }

    #[test]
    fn a_damaged_list_is_an_empty_one() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("data")).unwrap();
        fs::write(dir.path().join("data/recent.json"), "{\"files\": [{").unwrap();
        let (documents, recent) = start(dir.path());
        assert_eq!(names(&recent), [""; 0]);
        open(dir.path(), &documents, &recent, "a.txt");
        let (_, recent) = start(dir.path());
        assert_eq!(names(&recent), ["a.txt"]);
    }
}
