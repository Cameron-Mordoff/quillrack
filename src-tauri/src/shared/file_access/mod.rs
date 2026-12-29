//! Reads and replaces files the user has chosen. All disk access goes through here.

use std::{
    fs, io,
    path::{Path, PathBuf},
};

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

/// A file from an earlier run of the app.
pub struct Restored {
    pub path: PathBuf,
    /// The token worked but is out of date. Make a new one with `remember`.
    pub stale: bool,
    /// Access lasts until this is dropped. `None` means it does not expire.
    pub access: Option<Box<dyn Send>>,
}

pub trait FileAccess: Send + Sync {
    fn size(&self, path: &Path) -> io::Result<u64> {
        fs::metadata(path).map(|meta| meta.len())
    }

    fn read(&self, path: &Path) -> io::Result<Vec<u8>> {
        fs::read(path)
    }

    /// Swaps in new contents as one step. Readers see the old file or the new one, never a mix.
    /// Follows symlinks, so the link itself survives.
    fn replace(&self, path: &Path, contents: &[u8]) -> Result<(), ReplaceError>;

    /// Makes a token that `restore` accepts after a restart. Outside a sandbox the path is enough.
    fn remember(&self, path: &Path) -> io::Result<Vec<u8>> {
        path.to_str().map(|path| path.into()).ok_or_else(|| io::ErrorKind::InvalidFilename.into())
    }

    fn restore(&self, token: &[u8]) -> io::Result<Restored> {
        let path = std::str::from_utf8(token).map_err(io::Error::other)?.into();
        Ok(Restored { path, stale: false, access: None })
    }
}

/// The implementation for the current OS.
pub fn platform() -> Box<dyn FileAccess> {
    #[cfg(windows)]
    return Box::new(windows::WindowsFileAccess);
    #[cfg(target_os = "macos")]
    return Box::new(macos::MacFileAccess);
}
