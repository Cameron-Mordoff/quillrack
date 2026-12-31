use std::{
    fs,
    io::{self, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

use objc2::{rc::Retained, runtime::Bool};
use objc2_foundation::{
    NSData, NSError, NSFileManager, NSFileManagerItemReplacementOptions, NSSearchPathDirectory,
    NSSearchPathDomainMask, NSURL, NSURLBookmarkCreationOptions, NSURLBookmarkResolutionOptions, ns_string,
};

use super::{FileAccess, ReplaceError, Restored, SwapError, in_place};

pub struct MacFileAccess {
    pub backups: PathBuf,
}

impl FileAccess for MacFileAccess {
    fn replace(&self, path: &Path, contents: &[u8]) -> Result<(), ReplaceError> {
        let target = fs::canonicalize(path)?;
        // macOS would let us swap out a file that is marked as read-only, because that changes the
        // folder and not the file. Opening it for writing changes nothing, and fails if it is.
        let file = fs::OpenOptions::new().write(true).open(&target)?;
        // A swap would leave the other links with the old contents.
        let is_linked = file.metadata()?.nlink() > 1;
        drop(file);
        match if is_linked { Err(SwapError::Refused) } else { swap(&target, contents) } {
            Ok(()) => Ok(()),
            Err(SwapError::Refused) => in_place::write(&target, contents, &self.backups),
            Err(SwapError::Failed(error)) => Err(error),
        }
    }

    fn interrupted_saves(&self) -> Vec<PathBuf> {
        in_place::leftovers(&self.backups)
    }

    /// The sandbox forgets which files the user picked when the app quits. A security-scoped
    /// bookmark is Apple's way to get that access back.
    fn remember(&self, path: &Path) -> io::Result<Vec<u8>> {
        file_url(path)?
            .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
                NSURLBookmarkCreationOptions::WithSecurityScope,
                None,
                None,
            )
            .map(|bookmark| bookmark.to_vec())
            .map_err(|error| io_error(&error))
    }

    fn restore(&self, token: &[u8]) -> io::Result<Restored> {
        let mut stale = Bool::NO;
        // SAFETY: `stale` is a valid pointer for the whole call.
        let url = unsafe {
            NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
                &NSData::with_bytes(token),
                NSURLBookmarkResolutionOptions::WithSecurityScope,
                None,
                &mut stale,
            )
        }
        .map_err(|error| restore_error(&error))?;
        let path = url.to_file_path().ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
        // A bookmark follows a file, also when the user deletes it. What is saved there would be gone as
        // soon as the Trash is emptied.
        if is_in_trash(&path) {
            return Err(io::Error::new(io::ErrorKind::NotFound, "the file is in the Trash"));
        }
        let access = ScopedAccess::start(url)?;
        Ok(Restored { path, stale: stale.as_bool(), access: Some(Box::new(access)) })
    }
}

/// Access from a bookmark. Each start needs exactly one stop, or the app leaks kernel resources
/// until it can no longer open files.
struct ScopedAccess(Retained<NSURL>);

impl ScopedAccess {
    fn start(url: Retained<NSURL>) -> io::Result<Self> {
        // SAFETY: the matching stop is in `drop`.
        let started = unsafe { url.startAccessingSecurityScopedResource() };
        started.then_some(Self(url)).ok_or_else(|| io::ErrorKind::PermissionDenied.into())
    }
}

impl Drop for ScopedAccess {
    fn drop(&mut self) {
        // SAFETY: this value exists only if the start succeeded, and it is dropped once.
        unsafe { self.0.stopAccessingSecurityScopedResource() }
    }
}

fn swap(target: &Path, contents: &[u8]) -> Result<(), SwapError> {
    let target_url = file_url(target)?;
    // The sandbox grants the file but not its folder, so a temp file beside it would be denied.
    // The system picks a folder on the same volume that the app may write to.
    let manager = NSFileManager::defaultManager();
    let folder = manager.URLForDirectory_inDomain_appropriateForURL_create_error(
        NSSearchPathDirectory::ItemReplacementDirectory,
        NSSearchPathDomainMask::UserDomainMask,
        Some(&target_url),
        true,
    );
    let folder = folder.ok().and_then(|url| url.to_file_path()).ok_or(SwapError::Refused)?;

    let result = write_and_swap(&manager, target, &target_url, &folder, contents);
    // If the original was moved and not put back, it may be in this folder. Never delete it then.
    if !matches!(result, Err(SwapError::Failed(ReplaceError::Displaced { .. }))) {
        let _ = fs::remove_dir_all(&folder);
    }
    result
}

fn write_and_swap(
    manager: &NSFileManager,
    target: &Path,
    target_url: &NSURL,
    folder: &Path,
    contents: &[u8],
) -> Result<(), SwapError> {
    let temp_path = folder.join("contents");
    // Only for the owner, until it gets the permissions of the original.
    let mut temp = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&temp_path)?;
    temp.write_all(contents)?;
    temp.sync_all()?;
    drop(temp);

    let swapped = manager.replaceItemAtURL_withItemAtURL_backupItemName_options_resultingItemURL_error(
        target_url,
        &*file_url(&temp_path)?,
        None,
        NSFileManagerItemReplacementOptions::empty(),
        None,
    );
    swapped.map_err(|error| {
        if target.exists() {
            return SwapError::Refused;
        }
        let kept_at = original_location(&error).unwrap_or_else(|| folder.to_path_buf());
        SwapError::Failed(ReplaceError::Displaced { kept_at, source: io_error(&error) })
    })
}

/// Where Foundation says it left the original, if the swap failed halfway.
fn original_location(error: &NSError) -> Option<PathBuf> {
    let location = error.userInfo().objectForKey(ns_string!("NSFileOriginalItemLocationKey"))?;
    location.downcast::<NSURL>().ok()?.to_file_path()
}

fn file_url(path: &Path) -> io::Result<Retained<NSURL>> {
    NSURL::from_file_path(path).ok_or_else(|| io::Error::from(io::ErrorKind::InvalidFilename))
}

fn io_error(error: &NSError) -> io::Error {
    io::Error::other(error.localizedDescription().to_string())
}

/// The user's own Trash, the one of iCloud Drive, or the one of another drive.
fn is_in_trash(path: &Path) -> bool {
    path.components().any(|part| [".Trash", ".Trashes"].iter().any(|name| part.as_os_str() == *name))
}

/// Says if the file is gone, because that is no failure of the bookmark.
fn restore_error(error: &NSError) -> io::Error {
    /// `NSFileNoSuchFileError` and `NSFileReadNoSuchFileError`.
    const GONE: [isize; 2] = [4, 260];

    if error.domain().to_string() == "NSCocoaErrorDomain" && GONE.contains(&error.code()) {
        return io::Error::new(io::ErrorKind::NotFound, error.localizedDescription().to_string());
    }
    io_error(error)
}

#[cfg(test)]
mod tests {
    use std::{os::unix::fs::PermissionsExt, process::Command};

    use super::*;

    fn file_with(contents: &str) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.txt");
        fs::write(&path, contents).unwrap();
        (dir, path)
    }

    /// Backups go into a folder beside the file, so a test can see whether one was made.
    fn replace(path: &Path, contents: &[u8]) -> Result<(), ReplaceError> {
        let backups = path.parent().unwrap().join("backups");
        MacFileAccess { backups }.replace(path, contents)
    }

    fn run(program: &str, args: &[&str], path: &Path) -> String {
        let output = Command::new(program).args(args).arg(path).output().unwrap();
        assert!(output.status.success(), "{program}: {}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap()
    }

    /// The ACL entries only. The first line of `ls -le` holds the size and date, which do change.
    fn acl(path: &Path) -> Vec<String> {
        run("ls", &["-le"], path).lines().skip(1).map(str::to_owned).collect()
    }

    #[test]
    fn replaces_contents_and_leaves_no_extra_files() {
        let (dir, path) = file_with("old");
        replace(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn keeps_permissions() {
        let (_dir, path) = file_with("old");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        replace(&path, b"new").unwrap();
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o640);
    }

    #[test]
    fn keeps_acl() {
        let (_dir, path) = file_with("old");
        run("chmod", &["+a", "everyone allow read"], &path);
        let before = acl(&path);
        assert_eq!(before.len(), 1);
        replace(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(acl(&path), before);
    }

    /// Swapping in a new file counts as deleting the old one, so macOS refuses that.
    #[test]
    fn a_file_that_may_be_changed_but_not_deleted_is_written_in_place() {
        let (dir, path) = file_with("old");
        run("chmod", &["+a", "everyone deny delete"], &path);
        let before = acl(&path);
        replace(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(acl(&path), before);
        assert_eq!(fs::read_dir(dir.path().join("backups")).unwrap().count(), 0);
    }

    #[test]
    fn hard_links_keep_sharing_the_same_contents() {
        let (dir, path) = file_with("old");
        let link = dir.path().join("link.txt");
        fs::hard_link(&path, &link).unwrap();
        replace(&path, b"new").unwrap();
        assert_eq!(fs::read(&link).unwrap(), b"new");
        assert_eq!(fs::metadata(&path).unwrap().nlink(), 2);
        assert_eq!(fs::read_dir(dir.path().join("backups")).unwrap().count(), 0);
    }

    #[test]
    fn read_only_file_is_refused_and_unchanged() {
        let (_dir, path) = file_with("old");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o444)).unwrap();
        assert!(matches!(replace(&path, b"new"), Err(ReplaceError::Unchanged(_))));
        assert_eq!(fs::read(&path).unwrap(), b"old");
    }

    #[test]
    fn create_makes_a_new_file_and_never_overwrites_one() {
        let (dir, path) = file_with("old");
        let access = MacFileAccess { backups: dir.path().join("backups") };
        let error = access.create(&path, b"new").unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&path).unwrap(), b"old");

        let fresh = dir.path().join("fresh.txt");
        access.create(&fresh, b"new").unwrap();
        assert_eq!(fs::read(&fresh).unwrap(), b"new");
    }

    #[test]
    fn keeps_extended_attributes() {
        let (_dir, path) = file_with("old");
        run("xattr", &["-w", "com.example.note", "kept"], &path);
        replace(&path, b"new").unwrap();
        assert_eq!(run("xattr", &["-p", "com.example.note"], &path).trim(), "kept");
    }

    #[test]
    fn locked_file_is_refused_and_unchanged() {
        let (_dir, path) = file_with("old");
        run("chflags", &["uchg"], &path);
        let result = replace(&path, b"new");
        run("chflags", &["nouchg"], &path);
        assert!(matches!(result, Err(ReplaceError::Unchanged(_))));
        assert_eq!(fs::read(&path).unwrap(), b"old");
    }

    #[test]
    fn a_remembered_file_is_found_after_a_move_and_missing_after_a_delete() {
        let (dir, path) = file_with("old");
        let access = MacFileAccess { backups: dir.path().join("backups") };
        let token = access.remember(&path).unwrap();
        let moved = dir.path().join("moved.txt");
        fs::rename(&path, &moved).unwrap();
        let found = access.restore(&token).unwrap().path;
        assert_eq!(fs::canonicalize(found).unwrap(), fs::canonicalize(&moved).unwrap());
        fs::remove_file(&moved).unwrap();
        assert_eq!(access.restore(&token).err().unwrap().kind(), io::ErrorKind::NotFound);
    }

    #[test]
    fn a_file_in_the_trash_counts_as_deleted_until_it_is_put_back() {
        let (dir, path) = file_with("old");
        let access = MacFileAccess { backups: dir.path().join("backups") };
        let token = access.remember(&path).unwrap();
        // Not the real one, which belongs to the user.
        for trash in [".Trash", ".Trashes/501"] {
            let trash = dir.path().join(trash);
            fs::create_dir_all(&trash).unwrap();
            fs::rename(&path, trash.join("file.txt")).unwrap();
            assert_eq!(access.restore(&token).err().unwrap().kind(), io::ErrorKind::NotFound);
            fs::rename(trash.join("file.txt"), &path).unwrap();
            access.restore(&token).unwrap();
        }
    }

    #[test]
    fn missing_file_is_an_error_and_is_not_created() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("gone.txt");
        assert!(replace(&path, b"new").is_err());
        assert!(!path.exists());
    }

    #[test]
    fn symlink_survives_and_its_target_is_updated() {
        let (dir, path) = file_with("old");
        let link = dir.path().join("link.txt");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        replace(&link, b"new").unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(fs::read(&path).unwrap(), b"new");
    }
}
