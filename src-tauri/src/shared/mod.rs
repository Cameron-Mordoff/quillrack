//! Candidates for reuse in other apps. Nothing here may depend on Quillrack.

pub mod file_access;
pub mod menu;
#[cfg(target_os = "macos")]
pub mod quit_macos;
