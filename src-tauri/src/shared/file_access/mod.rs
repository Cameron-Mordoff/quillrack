//! Reads and replaces files the user has chosen. All disk access goes through here.

use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    time::SystemTime,
};

mod in_place;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

/// Why a replace failed, and where the original file is now.
#[derive(Debug)]
pub enum ReplaceError {
    /// The original is untouched.
    Unchanged(io::Error),
    /// The original is complete, but under another name.
    Displaced { kept_at: PathBuf, source: io::Error },
}

impl From<io::Error> for ReplaceError {
    fn from(source: io::Error) -> Self {
        Self::Unchanged(source)
    }
}

/// Why a new file could not take the place of the old one. The old one is still there, unless
/// `Failed` says otherwise.
enum SwapError {
    /// The folder or the file does not allow it. Writing in place may still work.
    Refused,
    /// Do not try anything else.
    Failed(ReplaceError),
}

impl From<io::Error> for SwapError {
    fn from(source: io::Error) -> Self {
        Self::Failed(source.into())
    }
}

/// A file from an earlier run of the app.
pub struct Restored {
    pub path: PathBuf,
    /// The token worked but is out of date. Make a new one with `remember`.
    pub stale: bool,
    /// Access lasts until this is dropped. `None` means it does not expire.
    pub access: Option<Box<dyn Send>>,
}

/// Tells without reading a file whether it was probably changed.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Stamp {
    pub size: u64,
    /// `None` if the file system does not know.
    pub modified: Option<SystemTime>,
}

pub trait FileAccess: Send + Sync {
    fn stamp(&self, path: &Path) -> io::Result<Stamp> {
        fs::metadata(path).map(|meta| Stamp { size: meta.len(), modified: meta.modified().ok() })
    }

    /// False if the folder of a file is gone too, for example because its drive is not connected.
    fn has_folder(&self, path: &Path) -> bool {
        let folder = path.parent().map(fs::metadata);
        !matches!(folder, Some(Err(error)) if error.kind() == io::ErrorKind::NotFound)
    }

    fn is_folder(&self, path: &Path) -> bool {
        fs::metadata(path).is_ok_and(|meta| meta.is_dir())
    }

    fn read(&self, path: &Path) -> io::Result<Vec<u8>> {
        fs::read(path)
    }

    /// The path without symlinks and other detours, to tell if two paths lead to the same file.
    /// Works for a file that does not exist if its folder does.
    fn real_path(&self, path: &Path) -> PathBuf {
        let in_real_folder = || Some(fs::canonicalize(path.parent()?).ok()?.join(path.file_name()?));
        fs::canonicalize(path).ok().or_else(in_real_folder).unwrap_or_else(|| path.to_path_buf())
    }

    /// Writes a file that does not exist yet. Fails with `AlreadyExists` if it does.
    fn create(&self, path: &Path, contents: &[u8]) -> io::Result<()> {
        let mut file = fs::File::create_new(path)?;
        let written = file.write_all(contents).and_then(|()| file.sync_all());
        if written.is_err() {
            drop(file);
            let _ = fs::remove_file(path);
        }
        written
    }

    /// Swaps in new contents as one step where possible, so readers see the old file or the new
    /// one and never a mix. Hard links, and files that may be changed but not deleted, are written
    /// in place instead, after a backup. Follows symlinks, so the link itself survives.
    fn replace(&self, path: &Path, contents: &[u8]) -> Result<(), ReplaceError>;

    /// Copies of originals whose save was cut off, for example by a power cut.
    fn interrupted_saves(&self) -> Vec<PathBuf>;

    /// Makes a token that `restore` accepts after a restart. Outside a sandbox the path is enough.
    fn remember(&self, path: &Path) -> io::Result<Vec<u8>> {
        path.to_str().map(|path| path.into()).ok_or_else(|| io::ErrorKind::InvalidFilename.into())
    }

    fn restore(&self, token: &[u8]) -> io::Result<Restored> {
        let path = std::str::from_utf8(token).map_err(io::Error::other)?.into();
        Ok(Restored { path, stale: false, access: None })
    }
}

/// The implementation for the current OS. `backups` must be a folder that only this user can read.
/// It is created when needed.
pub fn platform(backups: PathBuf) -> Box<dyn FileAccess> {
    #[cfg(windows)]
    return Box::new(windows::WindowsFileAccess { backups });
    #[cfg(target_os = "macos")]
    return Box::new(macos::MacFileAccess { backups });
}
