use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

use objc2::{rc::Retained, runtime::Bool};
use objc2_foundation::{
    NSData, NSError, NSFileManager, NSFileManagerItemReplacementOptions, NSSearchPathDirectory,
    NSSearchPathDomainMask, NSURL, NSURLBookmarkCreationOptions, NSURLBookmarkResolutionOptions, ns_string,
};

use super::{FileAccess, ReplaceError, Restored};

pub struct MacFileAccess;

impl FileAccess for MacFileAccess {
    fn replace(&self, path: &Path, contents: &[u8]) -> Result<(), ReplaceError> {
        let target = fs::canonicalize(path)?;
        let target_url = file_url(&target)?;

        // The sandbox grants the file but not its folder, so a temp file beside it would be denied.
        // The system picks a folder on the same volume that the app may write to.
        let manager = NSFileManager::defaultManager();
        let folder = manager
            .URLForDirectory_inDomain_appropriateForURL_create_error(
                NSSearchPathDirectory::ItemReplacementDirectory,
                NSSearchPathDomainMask::UserDomainMask,
                Some(&target_url),
                true,
            )
            .map_err(|error| io_error(&error))?
            .to_file_path()
            .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;

        let result = write_and_swap(&manager, &target, &target_url, &folder, contents);
        // If the original was moved and not put back, it may be in this folder. Never delete it then.
        if !matches!(result, Err(ReplaceError::Displaced { .. })) {
            let _ = fs::remove_dir_all(&folder);
        }
        result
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
        .map_err(|error| io_error(&error))?;
        let path = url.to_file_path().ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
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

fn write_and_swap(
    manager: &NSFileManager,
    target: &Path,
    target_url: &NSURL,
    folder: &Path,
    contents: &[u8],
) -> Result<(), ReplaceError> {
    let temp_path = folder.join("contents");
    let mut temp = fs::File::create_new(&temp_path)?;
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
        let source = io_error(&error);
        if target.exists() {
            return ReplaceError::Unchanged(source);
        }
        let kept_at = original_location(&error).unwrap_or_else(|| folder.to_path_buf());
        ReplaceError::Displaced { kept_at, source }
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
        MacFileAccess.replace(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn keeps_permissions() {
        let (_dir, path) = file_with("old");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        MacFileAccess.replace(&path, b"new").unwrap();
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o640);
    }

    #[test]
    fn keeps_acl() {
        let (_dir, path) = file_with("old");
        run("chmod", &["+a", "everyone allow read"], &path);
        let before = acl(&path);
        assert_eq!(before.len(), 1);
        MacFileAccess.replace(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(acl(&path), before);
    }

    /// Swapping in a new file counts as deleting the old one, so macOS refuses.
    #[test]
    fn file_that_may_not_be_deleted_is_refused_and_unchanged() {
        let (_dir, path) = file_with("old");
        run("chmod", &["+a", "everyone deny delete"], &path);
        let result = MacFileAccess.replace(&path, b"new");
        run("chmod", &["-N"], &path);
        assert!(matches!(result, Err(ReplaceError::Unchanged(_))));
        assert_eq!(fs::read(&path).unwrap(), b"old");
    }

    #[test]
    fn keeps_extended_attributes() {
        let (_dir, path) = file_with("old");
        run("xattr", &["-w", "com.example.note", "kept"], &path);
        MacFileAccess.replace(&path, b"new").unwrap();
        assert_eq!(run("xattr", &["-p", "com.example.note"], &path).trim(), "kept");
    }

    #[test]
    fn locked_file_is_refused_and_unchanged() {
        let (_dir, path) = file_with("old");
        run("chflags", &["uchg"], &path);
        let result = MacFileAccess.replace(&path, b"new");
        run("chflags", &["nouchg"], &path);
        assert!(matches!(result, Err(ReplaceError::Unchanged(_))));
        assert_eq!(fs::read(&path).unwrap(), b"old");
    }

    #[test]
    fn missing_file_is_an_error_and_is_not_created() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("gone.txt");
        assert!(MacFileAccess.replace(&path, b"new").is_err());
        assert!(!path.exists());
    }

    #[test]
    fn symlink_survives_and_its_target_is_updated() {
        let (dir, path) = file_with("old");
        let link = dir.path().join("link.txt");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        MacFileAccess.replace(&link, b"new").unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(fs::read(&path).unwrap(), b"new");
    }
}
