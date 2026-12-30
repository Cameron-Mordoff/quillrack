//! The recovery files: one file for each unsaved text, and a list that says what they are.
//!
//! Only the list counts. A text always goes to a new file, and then a list that names it is swapped
//! in as one step. So whenever the app is cut off, the list on disk fits the texts on disk.

use std::{
    collections::HashSet,
    fs::{self, File, TryLockError},
    io::{self, Write},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};

use crate::shared::hex;

const LIST: &str = "tabs.json";
const LOCK: &str = "lock";
/// A list that was never swapped in.
const UNFINISHED: &str = "unfinished-";
/// Next to the recovery files. Nothing in it is ever used or deleted.
const DAMAGED: &str = "session-damaged";
/// Goes up when an older version would read the list wrong.
const FORMAT: u32 = 1;

#[derive(Serialize, Deserialize)]
struct Versioned<T> {
    format: u32,
    list: T,
}

/// A complete text on disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Draft {
    pub number: u64,
    #[serde(with = "hex")]
    hash: [u8; 32],
}

pub struct Folder {
    path: PathBuf,
    last_number: u64,
    /// The list on disk, so that the same one is not written again.
    written: Option<Vec<u8>>,
    /// Two running apps would delete each other's files. The system lets go of it after a crash.
    lock: File,
}

impl Drop for Folder {
    /// Closing the file is not enough. A program that is being started has a copy of it for a moment,
    /// and the lock would last as long as that.
    fn drop(&mut self) {
        let _ = self.lock.unlock();
    }
}

fn invalid(error: impl Into<Box<dyn std::error::Error + Send + Sync>>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, error)
}

/// Only this user can look into it. On Windows, that is already so in the user's own data folder.
fn create_private(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.recursive(true).create(path)
}

impl Folder {
    /// Fails if another running app has it open.
    pub fn open(path: PathBuf) -> io::Result<Self> {
        create_private(&path)?;
        let lock = File::create(path.join(LOCK))?;
        lock.try_lock().map_err(|error| match error {
            TryLockError::WouldBlock => io::Error::other("another Quillrack is running"),
            TryLockError::Error(error) => error,
        })?;
        let mut folder = Self { path, last_number: 0, written: None, lock };
        folder.last_number = folder.numbers()?.into_iter().max().unwrap_or(0);
        for name in folder.names()?.iter().filter(|name| name.starts_with(UNFINISHED)) {
            let _ = fs::remove_file(folder.path.join(name));
        }
        Ok(folder)
    }

    fn names(&self) -> io::Result<Vec<String>> {
        let entries = fs::read_dir(&self.path)?;
        entries.map(|entry| Ok(entry?.file_name().to_string_lossy().into_owned())).collect()
    }

    /// Of every text in the folder, also those that are not in the list.
    fn numbers(&self) -> io::Result<Vec<u64>> {
        Ok(self.names()?.iter().filter_map(|name| name.strip_suffix(".txt")?.parse().ok()).collect())
    }

    fn text_path(&self, number: u64) -> PathBuf {
        self.path.join(format!("{number}.txt"))
    }

    /// Returns `None` if there is no list yet. An error means that the files need `set_aside`.
    pub fn read_list<T: DeserializeOwned>(&mut self) -> io::Result<Option<T>> {
        let bytes = match fs::read(self.path.join(LIST)) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                // The app always writes a list before the first text, so someone removed it.
                let is_empty = self.numbers()?.is_empty();
                return if is_empty { Ok(None) } else { Err(invalid("the list is missing")) };
            }
            result => result?,
        };
        let Versioned { format, list } = serde_json::from_slice(&bytes).map_err(invalid)?;
        if format != FORMAT {
            return Err(invalid("another version of the app wrote the list"));
        }
        self.written = Some(bytes);
        Ok(Some(list))
    }

    /// Swaps in a new list, and then deletes every text that is not in `keep`.
    pub fn write_list<T: Serialize>(&mut self, list: &T, keep: &HashSet<u64>) -> io::Result<()> {
        let bytes = serde_json::to_vec(&Versioned { format: FORMAT, list })?;
        if self.written.as_ref() != Some(&bytes) {
            // Readable only for this user, also on macOS.
            let mut file = tempfile::Builder::new().prefix(UNFINISHED).tempfile_in(&self.path)?;
            file.write_all(&bytes)?;
            file.as_file().sync_all()?;
            file.persist(self.path.join(LIST)).map_err(|error| error.error)?;
            self.written = Some(bytes);
        }
        for number in self.numbers()?.into_iter().filter(|number| !keep.contains(number)) {
            // If it is still there next time, it is tried again.
            let _ = fs::remove_file(self.text_path(number));
        }
        Ok(())
    }

    pub fn new_text(&mut self) -> io::Result<Writer> {
        self.last_number += 1;
        let mut options = fs::OpenOptions::new();
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let file = options.write(true).create_new(true).open(self.text_path(self.last_number))?;
        Ok(Writer { number: self.last_number, file, hash: Sha256::new(), length: 0 })
    }

    /// An error means that it is not what was written.
    pub fn read_text(&self, draft: &Draft) -> io::Result<String> {
        let bytes = fs::read(self.text_path(draft.number))?;
        if draft.hash != <[u8; 32]>::from(Sha256::digest(&bytes)) {
            return Err(invalid("the contents are not what was written"));
        }
        String::from_utf8(bytes).map_err(invalid)
    }

    /// Moves everything, or one text, to where it is never used or deleted. Returns that folder.
    pub fn set_aside(&mut self, only: Option<u64>) -> io::Result<PathBuf> {
        let damaged = self.path.with_file_name(DAMAGED);
        create_private(&damaged)?;
        let target = tempfile::Builder::new().prefix("").tempdir_in(damaged)?.keep();
        let names = match only {
            Some(number) => vec![format!("{number}.txt")],
            None => self.names()?,
        };
        for name in names.iter().filter(|&name| name != LOCK) {
            match fs::rename(self.path.join(name), target.join(name)) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
        }
        self.written = None;
        Ok(target)
    }
}

/// A text that is not complete yet. Until it is in the list, it does not count.
pub struct Writer {
    pub number: u64,
    file: File,
    hash: Sha256,
    length: u64,
}

impl Writer {
    /// `offset` is where the page thinks this piece belongs, so that none can get lost.
    pub fn append(&mut self, offset: u64, piece: &[u8]) -> io::Result<()> {
        if offset != self.length {
            return Err(invalid("a piece of the text is missing"));
        }
        self.file.write_all(piece)?;
        self.hash.update(piece);
        self.length += piece.len() as u64;
        Ok(())
    }

    pub fn finish(self) -> io::Result<Draft> {
        // Or a power cut could leave a list on disk that names an empty file.
        self.file.sync_all()?;
        Ok(Draft { number: self.number, hash: self.hash.finalize().into() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    type List = Vec<Draft>;

    fn folder() -> (tempfile::TempDir, Folder) {
        let dir = tempfile::tempdir().unwrap();
        let folder = Folder::open(dir.path().join("session")).unwrap();
        (dir, folder)
    }

    fn write(folder: &mut Folder, text: &str) -> Draft {
        let mut writer = folder.new_text().unwrap();
        let (start, end) = text.split_at(text.len() / 2);
        writer.append(0, start.as_bytes()).unwrap();
        writer.append(start.len() as u64, end.as_bytes()).unwrap();
        writer.finish().unwrap()
    }

    fn list(folder: &mut Folder, drafts: &[&Draft]) {
        let keep = drafts.iter().map(|draft| draft.number).collect();
        folder.write_list(&drafts, &keep).unwrap();
    }

    /// What the next start of the app finds.
    fn restart(folder: Folder) -> (Folder, io::Result<Option<List>>) {
        let path = folder.path.clone();
        drop(folder);
        let mut folder = Folder::open(path).unwrap();
        let list = folder.read_list();
        (folder, list)
    }

    #[test]
    fn texts_come_back_and_those_not_in_the_list_are_deleted() {
        let (_dir, mut folder) = folder();
        assert!(folder.read_list::<List>().unwrap().is_none());
        let (a, b) = (write(&mut folder, "one\r\ntwo"), write(&mut folder, ""));
        list(&mut folder, &[&a, &b]);

        let (mut folder, found) = restart(folder);
        let found = found.unwrap().unwrap();
        assert_eq!(folder.read_text(&found[0]).unwrap(), "one\r\ntwo");
        assert_eq!(folder.read_text(&found[1]).unwrap(), "");

        list(&mut folder, &[&b]);
        assert_eq!(folder.numbers().unwrap(), [b.number]);
        // A number is never used again while something could still refer to it.
        assert!(write(&mut folder, "new").number > b.number);
    }

    #[test]
    fn being_cut_off_at_any_moment_leaves_the_last_complete_state() {
        let (_dir, mut folder) = folder();
        let old = write(&mut folder, "old");
        list(&mut folder, &[&old]);

        // In the middle of a text, then with a complete text that is not in the list yet.
        folder.new_text().unwrap().append(0, b"ne").unwrap();
        write(&mut folder, "new");
        // In the middle of a list.
        fs::write(folder.path.join(format!("{UNFINISHED}x")), "{\"form").unwrap();

        let (mut folder, found) = restart(folder);
        let found = found.unwrap().unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(folder.read_text(&found[0]).unwrap(), "old");
        list(&mut folder, &[&found[0]]);
        let mut names = folder.names().unwrap();
        names.sort();
        assert_eq!(names, [format!("{}.txt", old.number).as_str(), LOCK, LIST]);
    }

    #[test]
    fn a_damaged_list_is_not_used_and_everything_is_kept() {
        let newer = format!("{{\"format\":{},\"list\":[]}}", FORMAT + 1);
        for damage in [Some(""), Some("{\"format\":1,\"list\":[{"), Some("\0\0\0\0"), Some(&newer), None] {
            let (dir, mut folder) = folder();
            let draft = write(&mut folder, "precious");
            list(&mut folder, &[&draft]);
            match damage {
                Some(contents) => fs::write(folder.path.join(LIST), contents).unwrap(),
                None => fs::remove_file(folder.path.join(LIST)).unwrap(),
            }

            let (mut folder, found) = restart(folder);
            assert!(found.is_err(), "{damage:?}");
            let kept_at = folder.set_aside(None).unwrap();
            assert!(kept_at.starts_with(dir.path().join(DAMAGED)));
            let text = kept_at.join(format!("{}.txt", draft.number));
            assert_eq!(fs::read_to_string(&text).unwrap(), "precious");

            // The app goes on with a fresh list, and leaves the old files alone.
            assert!(folder.read_list::<List>().unwrap().is_none());
            list(&mut folder, &[]);
            assert!(text.exists());
        }
    }

    #[test]
    fn a_damaged_text_is_noticed_and_kept() {
        for damage in [&b"half"[..], b"", b"half of ix", b"\xFF\xFE"] {
            let (_dir, mut folder) = folder();
            let draft = write(&mut folder, "half of it");
            fs::write(folder.text_path(draft.number), damage).unwrap();
            assert!(folder.read_text(&draft).is_err());
            let kept_at = folder.set_aside(Some(draft.number)).unwrap();
            assert_eq!(fs::read(kept_at.join(format!("{}.txt", draft.number))).unwrap(), damage);
        }
    }

    #[test]
    fn a_missing_piece_is_an_error() {
        let (_dir, mut folder) = folder();
        let mut writer = folder.new_text().unwrap();
        writer.append(0, b"one").unwrap();
        assert!(writer.append(0, b"one").is_err());
        assert!(writer.append(6, b"three").is_err());
    }

    #[test]
    fn only_one_app_can_use_it() {
        let (_dir, folder) = folder();
        let error = Folder::open(folder.path.clone()).err().unwrap();
        assert_eq!(error.to_string(), "another Quillrack is running");
    }

    #[test]
    fn the_next_start_can_use_it_even_if_a_copy_of_the_lock_is_still_open() {
        let (_dir, folder) = folder();
        let path = folder.path.clone();
        let _copy = folder.lock.try_clone().unwrap();
        drop(folder);
        Folder::open(path).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn only_this_user_can_read_it() {
        use std::os::unix::fs::PermissionsExt;
        let (_dir, mut folder) = folder();
        let draft = write(&mut folder, "secret");
        list(&mut folder, &[&draft]);
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&folder.path), 0o700);
        assert_eq!(mode(&folder.text_path(draft.number)), 0o600);
        assert_eq!(mode(&folder.path.join(LIST)), 0o600);
    }
}
