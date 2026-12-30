//! Says whether the app runs as administrator. Windows then blocks some things without a word, such as
//! files that are dropped from Explorer.

use std::sync::LazyLock;

use windows::{
    Win32::{
        Foundation::HANDLE,
        Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation},
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    },
    core::{Owned, Result},
};

/// False if Windows does not say. The rights of a running app never change, so this asks only once.
pub fn is_admin() -> bool {
    static IS_ADMIN: LazyLock<bool> = LazyLock::new(|| is_elevated().unwrap_or(false));
    *IS_ADMIN
}

fn is_elevated() -> Result<bool> {
    let mut elevation = TOKEN_ELEVATION::default();
    let size = size_of::<TOKEN_ELEVATION>() as u32;
    // SAFETY: `Owned` closes the handle once, `elevation` has the size that is given, and both outlive
    // the calls.
    unsafe {
        let mut token = Owned::new(HANDLE::default());
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut *token)?;
        GetTokenInformation(*token, TokenElevation, Some((&raw mut elevation).cast()), size, &mut 0)?;
    }
    Ok(elevation.TokenIsElevated != 0)
}

#[cfg(test)]
mod tests {
    use std::{env, path::PathBuf, process::Command};

    use super::*;

    #[test]
    fn it_agrees_with_windows() {
        // Not just `whoami`, because Git brings another program with that name.
        let whoami = PathBuf::from(env::var_os("SystemRoot").unwrap()).join(r"System32\whoami.exe");
        let output = Command::new(whoami).arg("/groups").output().unwrap();
        let groups = String::from_utf8_lossy(&output.stdout);
        // The levels "High" and "System".
        let is_high = ["S-1-16-12288", "S-1-16-16384"].iter().any(|level| groups.contains(level));
        assert!(output.status.success());
        assert_eq!(is_elevated().unwrap(), is_high);
    }
}
