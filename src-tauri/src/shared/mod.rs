//! Candidates for reuse in other apps. Nothing here may depend on Quillrack.

#[cfg(windows)]
pub mod admin_windows;
pub mod file_access;
pub mod hex;
pub mod menu;
#[cfg(windows)]
pub mod page_crash_windows;
#[cfg(target_os = "macos")]
pub mod quit_macos;
pub mod settings_file;
pub mod window_place;
