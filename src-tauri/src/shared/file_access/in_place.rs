//! Writes into the existing file, for files that must not or cannot be swapped for a new one.
//!
//! A swap is one step. This is not: a crash can leave a half-written file. So a backup is made and
//! checked first, and it is removed only once the new contents have been read back.

use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, Write},
    path::{Path, PathBuf},
};

use super::ReplaceError;

/// `target` must not be a symlink. `backups` is a private folder, created when needed.
pub fn write(target: &Path, contents: &[u8], backups: &Path) -> Result<(), ReplaceError> {
    write_with(overwrite, target, contents, backups)
}

/// Backups that are still there. Each belongs to a save that was cut off, or that failed and
/// could not be undone.
pub fn leftovers(backups: &Path) -> Vec<PathBuf> {
    let entries = fs::read_dir(backups).into_iter().flatten().flatten();
    entries.map(|entry| entry.path()).filter(|path| path.is_file()).collect()
}

/// The tests pass an `overwrite` that fails.
fn write_with(
    mut overwrite: impl FnMut(&mut File, &[u8]) -> io::Result<()>,
    target: &Path,
    contents: &[u8],
    backups: &Path,
) -> Result<(), ReplaceError> {
    // If the file may not be changed, this fails before anything has happened.
    let mut file = OpenOptions::new().read(true).write(true).open(target)?;
    let mut original = Vec::new();
    file.read_to_end(&mut original)?;
    let backup = back_up(&original, target, backups)?;

    let mut write =
        |contents: &[u8]| overwrite(&mut file, contents).and_then(|()| check(&mut file, contents));
    let result = match write(contents) {
        Ok(()) => Ok(()),
        Err(source) if write(&original).is_ok() => Err(ReplaceError::Unchanged(source)),
        Err(source) => return Err(ReplaceError::Displaced { kept_at: backup, source }),
    };
    let _ = fs::remove_file(&backup);
    result
}

fn back_up(original: &[u8], target: &Path, backups: &Path) -> io::Result<PathBuf> {
    fs::create_dir_all(backups)?;
    let mut prefix = target.file_name().unwrap_or_default().to_owned();
    prefix.push(".");
    let mut backup = tempfile::Builder::new().prefix(&prefix).suffix(".bak").tempfile_in(backups)?;
    backup.write_all(original)?;
    backup.as_file().sync_all()?;
    backup.rewind()?;
    check(backup.as_file_mut(), original)?;
    // From here on it stays until `write_with` removes it, even if the app crashes.
    Ok(backup.keep().map_err(|error| error.error)?.1)
}

fn overwrite(file: &mut File, contents: &[u8]) -> io::Result<()> {
    let length = contents.len() as u64;
    // On most Windows disks this reserves the space, so a full disk fails before anything is overwritten.
    if file.metadata()?.len() < length {
        file.set_len(length)?;
    }
    file.rewind()?;
    file.write_all(contents)?;
    file.set_len(length)?;
    file.sync_all()
}

fn check(file: &mut File, expected: &[u8]) -> io::Result<()> {
    let mut actual = Vec::with_capacity(expected.len());
    file.rewind()?;
    file.read_to_end(&mut actual)?;
    if actual == expected { Ok(()) } else { Err(io::Error::other("the disk returned other contents")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder with a file that holds "original", and the path for the backups.
    fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let (path, backups) = (dir.path().join("file.txt"), dir.path().join("backups"));
        fs::write(&path, "original").unwrap();
        (dir, path, backups)
    }

    #[test]
    fn writes_shorter_longer_and_empty_contents_and_removes_the_backup() {
        let (_dir, path, backups) = setup();
        for contents in ["new", "much longer than it was before", "", "again"] {
            write(&path, contents.as_bytes(), &backups).unwrap();
            assert_eq!(fs::read_to_string(&path).unwrap(), contents);
            assert!(leftovers(&backups).is_empty());
        }
    }

    #[test]
    fn a_write_that_fails_halfway_is_undone() {
        let (_dir, path, backups) = setup();
        let mut attempts = 0;
        let fails_once = |file: &mut File, contents: &[u8]| {
            attempts += 1;
            if attempts > 1 {
                return overwrite(file, contents);
            }
            // The backup must already be complete when the file is first touched.
            assert_eq!(fs::read(&leftovers(&backups)[0]).unwrap(), b"original");
            file.rewind()?;
            file.write_all(&contents[..5])?;
            Err(io::ErrorKind::StorageFull.into())
        };
        let result = write_with(fails_once, &path, b"new contents", &backups);
        assert!(
            matches!(result, Err(ReplaceError::Unchanged(error)) if error.kind() == io::ErrorKind::StorageFull)
        );
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert!(leftovers(&backups).is_empty());
    }

    #[test]
    fn a_failure_that_cannot_be_undone_keeps_the_backup_and_says_where() {
        let (_dir, path, backups) = setup();
        let always_fails = |file: &mut File, contents: &[u8]| {
            file.rewind()?;
            file.write_all(&contents[..5])?;
            Err(io::ErrorKind::NetworkDown.into())
        };
        match write_with(always_fails, &path, b"new contents", &backups) {
            Err(ReplaceError::Displaced { kept_at, .. }) => {
                assert_eq!(fs::read(&kept_at).unwrap(), b"original");
                assert!(kept_at.file_name().unwrap().to_str().unwrap().starts_with("file.txt."));
                assert_eq!(leftovers(&backups), [kept_at]);
            }
            other => panic!("must say where the original is: {other:?}"),
        }
    }

    #[test]
    fn a_disk_that_reports_success_but_stores_something_else_is_noticed() {
        let (_dir, path, backups) = setup();
        let mut attempts = 0;
        let lies_once = |file: &mut File, contents: &[u8]| {
            attempts += 1;
            if attempts > 1 { overwrite(file, contents) } else { overwrite(file, &contents[..3]) }
        };
        let result = write_with(lies_once, &path, b"new contents", &backups);
        assert!(matches!(result, Err(ReplaceError::Unchanged(_))));
        assert_eq!(fs::read(&path).unwrap(), b"original");
    }

    #[test]
    fn nothing_is_written_if_no_backup_can_be_made() {
        let (dir, path, _) = setup();
        let not_a_folder = dir.path().join("occupied");
        fs::write(&not_a_folder, "").unwrap();
        assert!(matches!(write(&path, b"new", &not_a_folder), Err(ReplaceError::Unchanged(_))));
        assert_eq!(fs::read(&path).unwrap(), b"original");
    }
}
