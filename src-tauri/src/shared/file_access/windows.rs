use std::{
    ffi::OsString,
    fs,
    io::{self, Write},
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
};

use windows::{
    Win32::{
        Foundation::ERROR_UNABLE_TO_MOVE_REPLACEMENT_2,
        Storage::FileSystem::{REPLACE_FILE_FLAGS, ReplaceFileW},
    },
    core::{HSTRING, PCWSTR},
};

use super::{FileAccess, ReplaceError};

pub struct WindowsFileAccess;

impl FileAccess for WindowsFileAccess {
    fn replace(&self, path: &Path, contents: &[u8]) -> Result<(), ReplaceError> {
        // Resolves symlinks and also lifts the MAX_PATH limit (\\?\ prefix).
        let target = fs::canonicalize(path)?;
        let folder = target.parent().ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;

        let mut temp = tempfile::Builder::new().prefix(".save-").suffix(".tmp").tempfile_in(folder)?;
        temp.write_all(contents)?;
        temp.as_file().sync_all()?;
        // Closes the handle, which ReplaceFileW needs, but still deletes the file on failure.
        let temp = temp.into_temp_path();

        let backup = backup_path(&temp);
        match replace_file(&target, &temp, &backup) {
            Ok(()) => {
                // The save has succeeded. A leftover backup is untidy, not a failed save.
                let _ = fs::remove_file(&backup);
                Ok(())
            }
            Err(error) => Err(recover(error, &target, &backup)),
        }
    }
}

fn backup_path(temp: &Path) -> PathBuf {
    let mut name = OsString::from(temp);
    name.push(".bak");
    name.into()
}

/// ReplaceFileW keeps the original's ACL, attributes, creation time and named streams.
/// Without a backup name, one of its failures leaves no file at `target`, so always pass one.
fn replace_file(target: &Path, replacement: &Path, backup: &Path) -> windows::core::Result<()> {
    let wide = |path: &Path| HSTRING::from_wide(&path.as_os_str().encode_wide().collect::<Vec<_>>());
    let (target, replacement, backup) = (wide(target), wide(replacement), wide(backup));
    // SAFETY: the three strings are NUL-terminated and outlive the call. The flags are zero
    // on purpose, so a failure to copy the ACL is an error and not a silent loss.
    unsafe {
        ReplaceFileW(
            PCWSTR(target.as_ptr()),
            PCWSTR(replacement.as_ptr()),
            PCWSTR(backup.as_ptr()),
            REPLACE_FILE_FLAGS(0),
            None,
            None,
        )
    }
}

/// In one documented failure the original has already been renamed to the backup. Put it back.
fn recover(error: windows::core::Error, target: &Path, backup: &Path) -> ReplaceError {
    let moved_aside = error.code() == ERROR_UNABLE_TO_MOVE_REPLACEMENT_2.to_hresult();
    let source = io::Error::from(error);
    if moved_aside && !target.exists() && fs::rename(backup, target).is_err() {
        return ReplaceError::Displaced { kept_at: backup.to_path_buf(), source };
    }
    ReplaceError::Unchanged(source)
}

#[cfg(test)]
mod tests {
    use std::{fs::OpenOptions, os::windows::fs::OpenOptionsExt, process::Command};

    use super::*;

    fn file_with(contents: &str) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.txt");
        fs::write(&path, contents).unwrap();
        (dir, path)
    }

    fn names_in(dir: &tempfile::TempDir) -> Vec<String> {
        let entries = fs::read_dir(dir.path()).unwrap();
        entries.map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect()
    }

    fn acl(path: &Path) -> String {
        let output = Command::new("icacls").arg(path).output().unwrap();
        assert!(output.status.success());
        String::from_utf8_lossy(&output.stdout).into_owned()
    }

    #[test]
    fn replaces_contents_and_leaves_no_extra_files() {
        let (dir, path) = file_with("old");
        WindowsFileAccess.replace(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(names_in(&dir), ["file.txt"]);
    }

    #[test]
    fn keeps_acl_named_streams_and_creation_time() {
        let (_dir, path) = file_with("old");
        // S-1-5-32-546 is the built-in Guests group: an entry the folder would never add itself.
        let grant = Command::new("icacls").arg(&path).args(["/grant", "*S-1-5-32-546:(R)"]).output();
        assert!(grant.unwrap().status.success());
        let stream = PathBuf::from(format!("{}:note", path.display()));
        fs::write(&stream, "kept").unwrap();
        let (acl_before, created) = (acl(&path), fs::metadata(&path).unwrap().created().unwrap());

        WindowsFileAccess.replace(&path, b"new").unwrap();

        assert_eq!(acl(&path), acl_before);
        assert_eq!(fs::read(&stream).unwrap(), b"kept");
        assert_eq!(fs::metadata(&path).unwrap().created().unwrap(), created);
    }

    #[test]
    fn read_only_file_is_refused_and_unchanged() {
        let (dir, path) = file_with("old");
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&path, permissions).unwrap();

        let result = WindowsFileAccess.replace(&path, b"new");

        assert!(matches!(result, Err(ReplaceError::Unchanged(_))));
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert_eq!(names_in(&dir), ["file.txt"]);
        // Windows cannot delete the temp folder while the file is read-only.
        assert!(Command::new("attrib").arg("-R").arg(&path).status().unwrap().success());
    }

    #[test]
    fn file_locked_by_another_program_is_refused_and_unchanged() {
        const FILE_SHARE_READ: u32 = 1;
        let (dir, path) = file_with("old");
        let lock = OpenOptions::new().read(true).share_mode(FILE_SHARE_READ).open(&path).unwrap();

        let result = WindowsFileAccess.replace(&path, b"new");

        assert!(matches!(result, Err(ReplaceError::Unchanged(_))));
        drop(lock);
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert_eq!(names_in(&dir), ["file.txt"]);
    }

    #[test]
    fn missing_file_is_an_error_and_is_not_created() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("gone.txt");
        assert!(WindowsFileAccess.replace(&path, b"new").is_err());
        assert!(names_in(&dir).is_empty());
    }

    #[test]
    fn original_moved_aside_is_put_back() {
        let (dir, path) = file_with("old");
        let backup = dir.path().join("file.bak");
        fs::rename(&path, &backup).unwrap();

        let error = ERROR_UNABLE_TO_MOVE_REPLACEMENT_2.to_hresult().into();
        assert!(matches!(recover(error, &path, &backup), ReplaceError::Unchanged(_)));
        assert_eq!(fs::read(&path).unwrap(), b"old");
    }

    #[test]
    fn original_that_cannot_be_put_back_is_reported_with_its_location() {
        let dir = tempfile::tempdir().unwrap();
        let backup = dir.path().join("file.bak");
        fs::write(&backup, "old").unwrap();

        let error = ERROR_UNABLE_TO_MOVE_REPLACEMENT_2.to_hresult().into();
        let unreachable = dir.path().join("no-such-folder").join("file.txt");
        match recover(error, &unreachable, &backup) {
            ReplaceError::Displaced { kept_at, .. } => assert_eq!(fs::read(kept_at).unwrap(), b"old"),
            ReplaceError::Unchanged(_) => panic!("must say where the original is"),
        }
    }

    #[test]
    fn symlink_survives_and_its_target_is_updated() {
        let (dir, path) = file_with("old");
        let link = dir.path().join("link.txt");
        if let Err(error) = std::os::windows::fs::symlink_file(&path, &link) {
            // Creating symlinks needs Developer Mode or an elevated shell. CI has that, so it must run there.
            assert!(std::env::var_os("CI").is_none(), "symlink test could not run: {error}");
            eprintln!("SKIPPED symlink test: {error}");
            return;
        }
        WindowsFileAccess.replace(&link, b"new").unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(fs::read(&path).unwrap(), b"new");
    }
}
