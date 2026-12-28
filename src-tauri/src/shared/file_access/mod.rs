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
}

/// The implementation for the current OS.
pub fn platform() -> Box<dyn FileAccess> {
    #[cfg(windows)]
    return Box::new(windows::WindowsFileAccess);
    #[cfg(target_os = "macos")]
    return Box::new(macos::MacFileAccess);
}
