//! Reads and writes a settings file that the user may also edit by hand. What the settings mean is up
//! to the page. This only says if the text is valid JSON, and where it is not.

use std::{
    fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use serde::Serialize;

use super::file_access::{FileAccess, ReplaceError};

/// Nobody writes that many settings, so it is some other file.
const LIMIT: u64 = 1024 * 1024;

/// What is wrong with the file, and where.
#[derive(Debug, PartialEq, Serialize)]
pub struct Mistake {
    /// Counted from 1.
    line: usize,
    message: String,
}

/// Without a mistake, the text is a JSON object. Without a text, there is no file.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Contents {
    text: Option<String>,
    mistake: Option<Mistake>,
}

impl Contents {
    pub fn valid(&self) -> Option<&str> {
        self.text.as_deref().filter(|_| self.mistake.is_none())
    }
}

/// Why the file was not written.
#[derive(Debug)]
pub enum WriteError {
    /// It is not what the caller has seen.
    Changed,
    Failed(io::Error),
}

pub struct SettingsFile {
    path: PathBuf,
    access: Box<dyn FileAccess>,
    /// Held while the file is compared and written.
    writing: Mutex<()>,
}

/// Works out the first mistake of a text that should be a JSON object.
fn mistake_in(text: &str) -> Option<Mistake> {
    match serde_json::from_str::<serde_json::Value>(text) {
        Ok(serde_json::Value::Object(_)) => None,
        Ok(_) => Some(Mistake { line: 1, message: "the settings have to be inside of { }".to_owned() }),
        Err(error) => {
            let position = format!(" at line {} column {}", error.line(), error.column());
            let message = error.to_string().replace(&position, "").replace('`', "");
            Some(Mistake { line: error.line().max(1), message })
        }
    }
}

impl SettingsFile {
    pub fn new(path: PathBuf, access: Box<dyn FileAccess>) -> Self {
        Self { path, access, writing: Mutex::default() }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The text without a BOM, or `None` if there is no file.
    fn text(&self) -> io::Result<Option<String>> {
        let bytes = match self.access.stamp(&self.path) {
            Ok(stamp) if stamp.size > LIMIT => return Err(io::Error::other("it is too large")),
            Ok(_) => self.access.read(&self.path)?,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let text = String::from_utf8(bytes).map_err(|_| io::Error::other("it is not UTF-8"))?;
        Ok(Some(text.strip_prefix('\u{feff}').map(str::to_owned).unwrap_or(text)))
    }

    pub fn read(&self) -> Contents {
        match self.text() {
            Ok(text) => Contents { mistake: text.as_deref().and_then(mistake_in), text },
            Err(error) => {
                let mistake = Mistake { line: 1, message: format!("the file cannot be read: {error}") };
                Contents { text: Some(String::new()), mistake: Some(mistake) }
            }
        }
    }

    /// `before` is what the caller has seen, so that a change by someone else is never lost.
    pub fn write(&self, text: &str, before: Option<&str>) -> Result<(), WriteError> {
        let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        if self.text().map_err(WriteError::Failed)?.as_deref() != before {
            return Err(WriteError::Changed);
        }
        let written = if before.is_some() {
            // Keeps a link to a file that is kept elsewhere, for example with other settings.
            self.access.replace(&self.path, text.as_bytes()).map_err(|error| match error {
                ReplaceError::Unchanged(source) | ReplaceError::Displaced { source, .. } => source,
            })
        } else {
            let folder = self.path.parent().map_or(Ok(()), fs::create_dir_all);
            folder.and_then(|()| self.access.create(&self.path, text.as_bytes()))
        };
        written.map_err(WriteError::Failed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::file_access::platform;

    fn in_folder() -> (tempfile::TempDir, SettingsFile) {
        let dir = tempfile::tempdir().unwrap();
        let access = platform(dir.path().join("backups"));
        let file = SettingsFile::new(dir.path().join("data/settings.json"), access);
        (dir, file)
    }

    #[test]
    fn a_missing_file_is_no_mistake() {
        let (_dir, file) = in_folder();
        assert_eq!(file.read(), Contents::default());
    }

    #[test]
    fn writes_only_over_what_the_caller_has_seen() {
        let (_dir, file) = in_folder();
        file.write("{}", None).unwrap();
        assert_eq!(file.read(), Contents { text: Some("{}".into()), mistake: None });
        assert!(matches!(file.write("{ }", None), Err(WriteError::Changed)));

        fs::write(file.path(), "{\"mine\": 1}").unwrap();
        assert!(matches!(file.write("{ }", Some("{}")), Err(WriteError::Changed)));
        assert_eq!(fs::read_to_string(file.path()).unwrap(), "{\"mine\": 1}");
        file.write("{ }", Some("{\"mine\": 1}")).unwrap();
        assert_eq!(fs::read_to_string(file.path()).unwrap(), "{ }");

        // Deleted meanwhile.
        fs::remove_file(file.path()).unwrap();
        assert!(matches!(file.write("{}", Some("{ }")), Err(WriteError::Changed)));
    }

    #[test]
    fn says_which_line_is_wrong() {
        let line = |text: &str| mistake_in(text).map(|it| it.line);
        assert_eq!(line("{\n  \"a\": 1,\n  \"b\": [1, 2]\n}\n"), None);
        assert_eq!(line("{\n  \"a\": 1\n  \"b\": 2\n}"), Some(3));
        assert_eq!(line("{\n  \"a\": 1,\n}"), Some(3));
        assert_eq!(line("{\n  // no comments\n}"), Some(2));
        assert_eq!(line("[]"), Some(1));
        assert_eq!(line(""), Some(1));

        let mistake = mistake_in("{\n  \"a\": 1\n  \"b\": 2\n}").unwrap();
        assert_eq!(mistake.message, "expected , or }");
    }

    #[test]
    fn a_bom_is_no_mistake_but_another_encoding_is() {
        let (_dir, file) = in_folder();
        fs::create_dir_all(file.path().parent().unwrap()).unwrap();
        fs::write(file.path(), "\u{feff}{}").unwrap();
        assert_eq!(file.read(), Contents { text: Some("{}".into()), mistake: None });
        file.write("{ }", Some("{}")).unwrap();

        // What `>` writes in Windows PowerShell 5.
        let utf16: Vec<u8> = "\u{feff}{}".encode_utf16().flat_map(u16::to_le_bytes).collect();
        fs::write(file.path(), &utf16).unwrap();
        assert!(file.read().mistake.unwrap().message.contains("not UTF-8"));
        assert!(matches!(file.write("{}", Some("")), Err(WriteError::Failed(_))));
        assert_eq!(fs::read(file.path()).unwrap(), utf16);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_stays_a_link() {
        let (dir, file) = in_folder();
        let real = dir.path().join("dotfiles.json");
        fs::write(&real, "{}").unwrap();
        fs::create_dir_all(file.path().parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&real, file.path()).unwrap();
        file.write("{ }", Some("{}")).unwrap();
        assert_eq!(fs::read_to_string(real).unwrap(), "{ }");
        assert!(fs::symlink_metadata(file.path()).unwrap().is_symlink());
    }
}
