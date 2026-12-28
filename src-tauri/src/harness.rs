//! Stand-ins for automated tests. Compiled only with `--features harness`, never in a release.

use std::{env, fs, path::PathBuf};

use crate::error::AppError;

const DIR: &str = "QUILLRACK_HARNESS_DIR";

/// Takes the place of the open dialog when QUILLRACK_HARNESS_DIR is set. The outer `None` means
/// "show the real dialog"; the inner one means "cancelled".
///
/// Each call uses up one line of `<dir>/pick`, which holds the file names in order. Anything that resolves outside that folder is refused,
/// so a broken test cannot open or save the user's own files.
pub fn pick() -> Option<Option<PathBuf>> {
    let dir = env::var_os(DIR)?;
    let choose = || {
        let dir = fs::canonicalize(dir).ok()?;
        let list = fs::read_to_string(dir.join("pick")).ok()?;
        let (name, rest) = list.split_once('\n').unwrap_or((&list, ""));
        fs::write(dir.join("pick"), rest).ok()?;
        let path = fs::canonicalize(dir.join(name.trim())).ok()?;
        path.starts_with(&dir).then_some(path)
    };
    Some(choose())
}

/// What to run, as JSON. scripts/harness.mjs sets it.
#[tauri::command]
pub fn harness_scenario() -> Option<String> {
    env::var("QUILLRACK_HARNESS_SCENARIO").ok()
}

/// Writes the result where scripts/harness.mjs waits for it. The rename makes it appear complete.
/// Without a folder it goes to standard output, which works inside the macOS sandbox too.
#[tauri::command]
pub fn harness_report(report: String) -> Result<(), AppError> {
    let Some(dir) = env::var_os(DIR).map(PathBuf::from) else {
        println!("HARNESS sandbox={}", env::var("APP_SANDBOX_CONTAINER_ID").unwrap_or_default());
        if let Some(path) = env::var_os("QUILLRACK_HARNESS_FORBIDDEN") {
            match fs::read(path) {
                Ok(_) => println!("HARNESS forbidden=ALLOWED"),
                Err(error) => println!("HARNESS forbidden=denied: {error}"),
            }
        }
        println!("HARNESS report={report}");
        return Ok(());
    };
    let (partial, done) = (dir.join("result.partial"), dir.join("result.json"));
    fs::write(&partial, report)
        .and_then(|()| fs::rename(&partial, &done))
        .map_err(|source| AppError::Save { name: "result.json".into(), source })
}
