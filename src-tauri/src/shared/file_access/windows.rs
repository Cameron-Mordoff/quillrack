use std::{
    ffi::OsString,
    fs::{self, File},
    io::{self, Write},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
};

use windows::{
    Win32::{
        Foundation::{
            ERROR_UNABLE_TO_MOVE_REPLACEMENT_2, GENERIC_READ, GENERIC_WRITE, HANDLE, HLOCAL, LocalFree,
        },
        Security::{
            Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1},
            PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES,
        },
        Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, CREATE_NEW, CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_NONE,
            GetFileInformationByHandle, REPLACE_FILE_FLAGS, ReplaceFileW,
        },
    },
    core::{HSTRING, PCWSTR, w},
};

use super::{FileAccess, ReplaceError, SwapError, in_place};

pub struct WindowsFileAccess {
    pub backups: PathBuf,
}

impl FileAccess for WindowsFileAccess {
    fn replace(&self, path: &Path, contents: &[u8]) -> Result<(), ReplaceError> {
        // Resolves symlinks and also lifts the MAX_PATH limit (\\?\ prefix).
        let target = fs::canonicalize(path)?;
        // A swap would leave the other links with the old contents.
        let swapped = if links(&target)? > 1 { Err(SwapError::Refused) } else { swap(&target, contents) };
        match swapped {
            Ok(()) => Ok(()),
            Err(SwapError::Refused) => in_place::write(&target, contents, &self.backups),
            Err(SwapError::Failed(error)) => Err(error),
        }
    }

    fn interrupted_saves(&self) -> Vec<PathBuf> {
        in_place::leftovers(&self.backups)
    }
}

fn swap(target: &Path, contents: &[u8]) -> Result<(), SwapError> {
    let folder = target.parent().ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
    let mut builder = tempfile::Builder::new();
    let temp = builder.prefix(".save-").suffix(".tmp").make_in(folder, create_private);
    let mut temp = temp.map_err(|_| SwapError::Refused)?;
    temp.write_all(contents)?;
    temp.as_file().sync_all()?;
    // Closes the handle, which ReplaceFileW needs, but still deletes the file on failure.
    let temp = temp.into_temp_path();

    let backup = backup_path(&temp);
    match replace_file(target, &temp, &backup) {
        Ok(()) => {
            // The save has succeeded. A leftover backup is untidy, not a failed save.
            let _ = fs::remove_file(&backup);
            Ok(())
        }
        Err(error) => Err(match recover(error, target, &backup) {
            ReplaceError::Unchanged(_) => SwapError::Refused,
            displaced => SwapError::Failed(displaced),
        }),
    }
}

/// How many names the file has.
fn links(path: &Path) -> io::Result<u32> {
    let file = File::open(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the handle is open and `info` is valid for the whole call.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }?;
    Ok(info.nNumberOfLinks)
}

/// Makes a new file that only its owner can open. It holds the new contents before it has the
/// permissions of the original, and the folder may let more people in than the original does.
fn create_private(path: &Path) -> io::Result<File> {
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    // "P" ignores what the folder would add, and "FA" for "OW" is full access for the owner.
    // SAFETY: the string is a constant, and `descriptor` is freed below.
    unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            w!("D:P(A;;FA;;;OW)"),
            SDDL_REVISION_1,
            &mut descriptor,
            None,
        )
    }?;
    let attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor.0,
        bInheritHandle: false.into(),
    };
    // SAFETY: the path is NUL-terminated, and it and `attributes` outlive the call. The new handle
    // is owned by nobody else. `descriptor` came from the call above and is not used again.
    unsafe {
        let handle = CreateFileW(
            &wide(path),
            GENERIC_READ.0 | GENERIC_WRITE.0,
            FILE_SHARE_NONE,
            Some(&attributes),
            CREATE_NEW,
            FILE_ATTRIBUTE_NORMAL,
            None,
        );
        LocalFree(Some(HLOCAL(descriptor.0)));
        Ok(OwnedHandle::from_raw_handle(handle?.0).into())
    }
}

fn wide(path: &Path) -> HSTRING {
    HSTRING::from_wide(&path.as_os_str().encode_wide().collect::<Vec<_>>())
}

fn backup_path(temp: &Path) -> PathBuf {
    let mut name = OsString::from(temp);
    name.push(".bak");
    name.into()
}

/// ReplaceFileW keeps the original's ACL, attributes, creation time and named streams.
/// Without a backup name, one of its failures leaves no file at `target`, so always pass one.
fn replace_file(target: &Path, replacement: &Path, backup: &Path) -> windows::core::Result<()> {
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

    /// Backups go into a folder beside the file, so `names_in` shows whether one was made.
    fn replace(path: &Path, contents: &[u8]) -> Result<(), ReplaceError> {
        let backups = path.parent().unwrap().join("backups");
        WindowsFileAccess { backups }.replace(path, contents)
    }

    fn icacls(path: &Path, args: &[&str]) {
        let output = Command::new("icacls").arg(path).args(args).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stdout));
    }

    fn names_in(dir: &tempfile::TempDir) -> Vec<String> {
        let entries = fs::read_dir(dir.path()).unwrap();
        entries.map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect()
    }

    /// The ACL as SDDL, such as `D:AI(A;ID;FA;;;SY)`. It also says if the file inherits from its folder.
    fn acl(path: &Path) -> String {
        let dir = tempfile::tempdir().unwrap();
        let saved = dir.path().join("acl");
        icacls(path, &["/save", saved.to_str().unwrap()]);
        let units: Vec<_> =
            fs::read(saved).unwrap().chunks(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
        String::from_utf16(&units).unwrap().lines().nth(1).unwrap().to_owned()
    }

    #[test]
    fn replaces_contents_and_leaves_no_extra_files() {
        let (dir, path) = file_with("old");
        replace(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(names_in(&dir), ["file.txt"]);
    }

    #[test]
    fn keeps_acl_named_streams_and_creation_time() {
        let (_dir, path) = file_with("old");
        // S-1-5-32-546 is the built-in Guests group: an entry the folder would never add itself.
        icacls(&path, &["/grant", "*S-1-5-32-546:(R)"]);
        let stream = PathBuf::from(format!("{}:note", path.display()));
        fs::write(&stream, "kept").unwrap();
        let (acl_before, created) = (acl(&path), fs::metadata(&path).unwrap().created().unwrap());

        replace(&path, b"new").unwrap();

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

        let result = replace(&path, b"new");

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

        let result = replace(&path, b"new");

        assert!(matches!(result, Err(ReplaceError::Unchanged(_))));
        drop(lock);
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert_eq!(names_in(&dir), ["file.txt"]);
    }

    #[test]
    fn missing_file_is_an_error_and_is_not_created() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("gone.txt");
        assert!(replace(&path, b"new").is_err());
        assert!(names_in(&dir).is_empty());
    }

    #[test]
    fn hard_links_keep_sharing_the_same_contents() {
        let (dir, path) = file_with("old");
        let link = dir.path().join("link.txt");
        fs::hard_link(&path, &link).unwrap();
        assert_eq!(links(&path).unwrap(), 2, "this disk does not report hard links");
        replace(&path, b"new").unwrap();
        assert_eq!(fs::read(&link).unwrap(), b"new");
        assert_eq!(links(&path).unwrap(), 2);
        assert!(fs::read_dir(dir.path().join("backups")).unwrap().next().is_none());
    }

    #[test]
    fn a_file_that_may_be_changed_but_not_deleted_is_written_in_place() {
        let (dir, path) = file_with("old");
        // Either right is enough to delete a file, so both have to go. S-1-1-0 is Everyone.
        icacls(&path, &["/deny", "*S-1-1-0:(DE)"]);
        icacls(dir.path(), &["/deny", "*S-1-1-0:(DC)"]);
        let acl_before = acl(&path);
        assert!(fs::remove_file(&path).is_err(), "the test did not take away the right to delete");

        let result = replace(&path, b"new");
        let acl_after = acl(&path);
        icacls(dir.path(), &["/remove:d", "*S-1-1-0"]);

        result.unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(acl_after, acl_before);
        assert_eq!(names_in(&dir), ["backups", "file.txt"]);
    }

    #[test]
    fn a_folder_that_allows_no_new_files_does_not_prevent_a_save() {
        let (dir, path) = file_with("old");
        let backups = tempfile::tempdir().unwrap();
        icacls(dir.path(), &["/deny", "*S-1-1-0:(WD)"]);
        assert!(File::create_new(dir.path().join("other")).is_err(), "the folder still allows new files");
        let access = WindowsFileAccess { backups: backups.path().into() };
        let result = access.replace(&path, b"new");
        icacls(dir.path(), &["/remove:d", "*S-1-1-0"]);
        result.unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
    }

    #[test]
    fn the_temporary_file_is_only_for_its_owner() {
        let dir = tempfile::tempdir().unwrap();
        icacls(dir.path(), &["/grant", "*S-1-5-32-546:(OI)(CI)(R)"]);
        let (inherits, private) = (dir.path().join("inherits"), dir.path().join("private"));
        fs::write(&inherits, "").unwrap();
        drop(create_private(&private).unwrap());
        assert!(acl(&inherits).contains(";;;BG)"), "the folder does not let guests in");
        assert_eq!(acl(&private), "D:P(A;;FA;;;OW)");
        // And it does not stay that way: the saved file has the permissions of the original.
        let acl_before = acl(&inherits);
        replace(&inherits, b"new").unwrap();
        assert_eq!(acl(&inherits), acl_before);
    }

    #[test]
    fn create_makes_a_new_file_and_never_overwrites_one() {
        let (dir, path) = file_with("old");
        let access = WindowsFileAccess { backups: dir.path().join("backups") };
        let error = access.create(&path, b"new").unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&path).unwrap(), b"old");

        let fresh = dir.path().join("fresh.txt");
        access.create(&fresh, b"new").unwrap();
        assert_eq!(fs::read(&fresh).unwrap(), b"new");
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
        replace(&link, b"new").unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(fs::read(&path).unwrap(), b"new");
    }
}
