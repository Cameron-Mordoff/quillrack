use std::{io, path::PathBuf};

use serde::{Serialize, Serializer, ser::SerializeStruct};

/// Every failure a command can report. The message is shown to the user as is,
/// so it says what happened to their file. Never include file contents.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("\"{name}\" could not be opened: {source}")]
    Open { name: String, source: io::Error },

    #[error("\"{name}\" is a folder. Quillrack opens files only.")]
    Folder { name: String },

    #[error("\"{name}\" was deleted or moved, so it is not in the list of recent files any more.")]
    NotRecent { name: String },

    #[error("A file from last time could not be reopened. Open it again to continue: {source}")]
    Reopen { source: io::Error },

    #[error("\"{name}\" is {size_mb} MB. This version opens files up to {limit_mb} MB.")]
    TooLarge { name: String, size_mb: u64, limit_mb: u64 },

    #[error("\"{name}\" was not saved. The file on disk is unchanged: {source}")]
    Save { name: String, source: io::Error },

    #[error("\"{name}\" could not be created: {source}")]
    Create { name: String, source: io::Error },

    #[error("\"{name}\" is open in another tab. Close that tab first, or choose another name.")]
    OpenElsewhere { name: String },

    #[error("This file has no name yet. Use Save As.")]
    Unnamed,

    #[error(
        "\"{name}\" was not saved, and the original could not be put back in place. \
         The original is safe at {}: {source}",
        kept_at.display()
    )]
    Displaced { name: String, kept_at: PathBuf, source: io::Error },

    #[error(
        "\"{name}\" was changed by another program, so it was not saved. Choose above the text which \
         version to keep, or use Save As to keep both."
    )]
    ChangedOnDisk { name: String },

    #[error("\"{name}\" was changed once more. Please choose again.")]
    ChangedAgain { name: String },

    #[error("\"{name}\" was deleted or moved, so it was not saved. Use Save As to choose another place.")]
    Missing { name: String },

    #[error(
        "\"{name}\" was not saved, because its folder cannot be found. Try again when its drive is \
         connected, or use Save As to choose another place."
    )]
    MissingFolder { name: String },

    #[error(
        "\"{name}\" was not saved. The character on line {line}, column {column} does not exist in \
         {encoding}. Remove it, or convert the file to UTF-8."
    )]
    Unmappable { name: String, encoding: &'static str, line: usize, column: usize },

    #[error("This encoding is not supported.")]
    UnknownEncoding,

    #[error("\"{name}\" is open read-only.")]
    ReadOnly { name: String },

    #[error("This document is no longer open.")]
    NotOpen,

    #[error("The editor sent text that cannot be saved safely. Nothing was written.")]
    InvalidText,

    #[error("Unsaved text is not protected against a crash right now: {source}")]
    Unprotected { source: io::Error },

    #[error("The recovery files from last time cannot be used. They are kept at {}", kept_at.display())]
    DamagedSession { kept_at: PathBuf },

    #[error("The unsaved text of \"{name}\" is damaged. It is kept at {}", kept_at.display())]
    DamagedDraft { name: String, kept_at: PathBuf },

    #[error("The settings could not be saved: {source}")]
    Settings { source: io::Error },

    #[error("The settings file was changed by another program at the same time. Please try again.")]
    SettingsChanged,

    #[error("The tab has your unsaved text, but \"{name}\" itself could not be read: {reason}")]
    DraftOnly { name: String, reason: String },
}

impl AppError {
    fn code(&self) -> &'static str {
        match self {
            Self::Open { .. } => "open",
            Self::Folder { .. } => "folder",
            Self::NotRecent { .. } => "notRecent",
            Self::Reopen { .. } => "reopen",
            Self::TooLarge { .. } => "tooLarge",
            Self::Save { .. } => "save",
            Self::Create { .. } => "create",
            Self::OpenElsewhere { .. } => "openElsewhere",
            Self::Unnamed => "unnamed",
            Self::Displaced { .. } => "displaced",
            Self::ChangedOnDisk { .. } => "changedOnDisk",
            Self::ChangedAgain { .. } => "changedAgain",
            Self::Missing { .. } => "missing",
            Self::MissingFolder { .. } => "missingFolder",
            Self::Unmappable { .. } => "unmappable",
            Self::UnknownEncoding => "unknownEncoding",
            Self::ReadOnly { .. } => "readOnly",
            Self::NotOpen => "notOpen",
            Self::InvalidText => "invalidText",
            Self::Unprotected { .. } => "unprotected",
            Self::DamagedSession { .. } => "damagedSession",
            Self::DamagedDraft { .. } => "damagedDraft",
            Self::DraftOnly { .. } => "draftOnly",
            Self::Settings { .. } => "settings",
            Self::SettingsChanged => "settingsChanged",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut out = serializer.serialize_struct("AppError", 2)?;
        out.serialize_field("code", self.code())?;
        out.serialize_field("message", &self.to_string())?;
        out.end()
    }
}
