//! Stand-ins for automated tests. Compiled only with `--features harness`, never in a release.

use std::{env, fs, path::PathBuf};

/// Takes the place of the open dialog when QUILLRACK_HARNESS_DIR is set. The outer `None` means
/// "show the real dialog"; the inner one means "cancelled".
///
/// The file name comes from `<dir>/pick`. Anything that resolves outside that folder is refused,
/// so a broken test cannot open or save the user's own files.
pub fn pick() -> Option<Option<PathBuf>> {
    let dir = env::var_os("QUILLRACK_HARNESS_DIR")?;
    let choose = || {
        let dir = fs::canonicalize(dir).ok()?;
        let name = fs::read_to_string(dir.join("pick")).ok()?;
        let path = fs::canonicalize(dir.join(name.trim())).ok()?;
        path.starts_with(&dir).then_some(path)
    };
    Some(choose())
}
