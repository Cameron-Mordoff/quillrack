//! Decides whether a file can be edited without damaging it, and turns editor text back into bytes.

use serde::{Deserialize, Serialize};

use super::charset::{self, Charset};

/// How the lines of a file end. The editor keeps track of them and sends them back when saving.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineEnding {
    Lf,
    Crlf,
    /// Used by old Mac files.
    Cr,
    Mixed,
}

impl LineEnding {
    /// Used when a file has no line breaks to copy.
    pub const NATIVE: Self = if cfg!(windows) { Self::Crlf } else { Self::Lf };

    fn of(text: &str) -> Self {
        let mut found = None;
        let bytes = text.as_bytes();
        let mut at = 0;
        while let Some(&byte) = bytes.get(at) {
            let ending = match byte {
                b'\n' => Self::Lf,
                b'\r' if bytes.get(at + 1) == Some(&b'\n') => Self::Crlf,
                b'\r' => Self::Cr,
                _ => {
                    at += 1;
                    continue;
                }
            };
            if found.is_some_and(|found| found != ending) {
                return Self::Mixed;
            }
            found = Some(ending);
            at += if ending == Self::Crlf { 2 } else { 1 };
        }
        found.unwrap_or(Self::NATIVE)
    }
}

/// Why a file is opened read-only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum ReadOnlyReason {
    #[error("this looks like a binary file")]
    Binary,
    /// Also covers valid text that would come back as different bytes.
    #[error("parts of this file are not valid {}", .0.name())]
    NotReversible(Charset),
    /// A text that comes with the app. There is no file to save it to.
    #[error("it is part of Quillrack")]
    BuiltIn,
}

/// A file as the editor gets it.
pub struct Loaded {
    /// Without the BOM, and with the file's own line breaks.
    pub text: String,
    /// `None` for binary files.
    pub charset: Option<Charset>,
    /// `None` for binary files.
    pub line_ending: Option<LineEnding>,
    pub read_only: Option<ReadOnlyReason>,
}

/// Uses the encoding the user chose, or else works it out.
pub fn load(bytes: Vec<u8>, chosen: Option<Charset>) -> Loaded {
    let charset = match chosen {
        Some(chosen) => Some(chosen.for_file(&bytes)),
        None => charset::detect(&bytes),
    };
    let Some(charset) = charset else {
        let text = String::from_utf8_lossy(&bytes).into_owned();
        return Loaded { text, charset: None, line_ending: None, read_only: Some(ReadOnlyReason::Binary) };
    };
    let (text, read_only) = match charset::decode(bytes, charset) {
        Err(text) => (text, Some(ReadOnlyReason::NotReversible(charset))),
        Ok(text) if text.contains('\0') => (text, Some(ReadOnlyReason::Binary)),
        Ok(text) => (text, None),
    };
    let line_ending = Some(LineEnding::of(&text));
    Loaded { text, charset: Some(charset), line_ending, read_only }
}

/// Why editor text could not be turned into file bytes.
#[derive(Debug, PartialEq, Eq)]
pub enum EncodeError {
    /// The editor always sends UTF-8. Anything else would not round-trip.
    InvalidText,
    /// Counted from 1, in characters.
    Unmappable { line: usize, column: usize },
}

/// The text must already have the line breaks to write.
pub fn encode(text: &[u8], charset: Charset) -> Result<Vec<u8>, EncodeError> {
    let text = std::str::from_utf8(text).map_err(|_| EncodeError::InvalidText)?;
    charset::encode(text, charset).map_err(|position| {
        let before = &text[..position];
        let line_breaks = before.matches(['\r', '\n']).count() - before.matches("\r\n").count();
        let line_start = before.rfind(['\r', '\n']).map_or(0, |at| at + 1);
        EncodeError::Unmappable { line: line_breaks + 1, column: before[line_start..].chars().count() + 1 }
    })
}

#[cfg(test)]
pub mod tests {
    use std::{collections::BTreeMap, fs, path::Path};

    use super::*;

    pub fn fixtures() -> BTreeMap<String, Vec<u8>> {
        let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test-fixtures");
        let entries = fs::read_dir(folder).unwrap().map(|entry| entry.unwrap());
        entries.map(|e| (e.file_name().into_string().unwrap(), fs::read(e.path()).unwrap())).collect()
    }

    /// Encoding, BOM and line ending, or the start of the reason for opening read-only.
    fn describe(loaded: &Loaded) -> String {
        match (loaded.read_only, loaded.charset, loaded.line_ending) {
            (None, Some(charset), Some(line_ending)) => {
                format!("{}{} {line_ending:?}", charset.name(), if charset.bom { " BOM" } else { "" })
            }
            (Some(ReadOnlyReason::NotReversible(charset)), ..) => format!("not valid {}", charset.name()),
            (reason, ..) => format!("{reason:?}"),
        }
    }

    #[test]
    fn every_fixture_is_classified_and_round_trips() {
        let native = format!("UTF-8 {:?}", LineEnding::NATIVE);
        let expected = BTreeMap::from([
            ("ansi-escapes.txt", "UTF-8 Lf"),
            ("big5.txt", "Big5 Crlf"),
            ("binary.bin", "Some(Binary)"),
            ("cr-progress.txt", "UTF-8 Mixed"),
            // Two line breaks, a CR and then a CRLF. The editor also shows it as two.
            ("crcrlf.txt", "UTF-8 Mixed"),
            ("crlf.txt", "UTF-8 Crlf"),
            ("empty.txt", &native),
            ("euc-kr.txt", "EUC-KR Crlf"),
            ("gbk.txt", "GBK Crlf"),
            // Same Russian letters as KOI8-R. The detector reports only this one of the two.
            ("koi8-r.txt", "KOI8-U Lf"),
            ("lf.txt", "UTF-8 Lf"),
            ("lfcr.txt", "UTF-8 Mixed"),
            ("lone-cr.txt", "UTF-8 Cr"),
            ("mixed-endings.txt", "UTF-8 Mixed"),
            ("mixed-no-final-newline.txt", "UTF-8 Mixed"),
            ("mixed-three-kinds.txt", "UTF-8 Mixed"),
            ("mixed-utf16le-bom.txt", "UTF-16LE BOM Mixed"),
            ("no-final-newline.txt", "UTF-8 Lf"),
            ("no-newline.txt", &native),
            ("only-newlines.txt", "UTF-8 Lf"),
            ("shift-jis.txt", "Shift_JIS Crlf"),
            ("unicode.txt", "UTF-8 Lf"),
            ("utf16be-bom-lf.txt", "UTF-16BE BOM Lf"),
            ("utf16be-no-bom-crlf.txt", "UTF-16BE Crlf"),
            ("utf16le-bom-lf.txt", "UTF-16LE BOM Lf"),
            ("utf16le-bom.txt", "UTF-16LE BOM Crlf"),
            ("utf16le-lone-surrogate.txt", "not valid UTF-16LE"),
            ("utf16le-no-bom.txt", "UTF-16LE Lf"),
            ("utf16le-odd-length.txt", "not valid UTF-16LE"),
            ("utf32le-bom.txt", "Some(Binary)"),
            ("utf8-bom-crlf.txt", "UTF-8 BOM Crlf"),
            ("utf8-bom-lf.txt", "UTF-8 BOM Lf"),
            ("utf8-double-bom.txt", "UTF-8 BOM Lf"),
            ("windows-1250.txt", "windows-1250 Crlf"),
            ("windows-1251.txt", "windows-1251 Crlf"),
            ("windows-1252-every-high-byte.txt", "windows-1252 Lf"),
            ("windows-1252.txt", "windows-1252 Crlf"),
        ]);

        let fixtures = fixtures();
        // A fixture without an expectation would otherwise go untested.
        assert!(fixtures.keys().map(String::as_str).eq(expected.keys().copied()));
        for (name, bytes) in &fixtures {
            let loaded = load(bytes.clone(), None);
            assert_eq!(describe(&loaded), expected[name.as_str()], "{name}");
            if loaded.read_only.is_none() {
                let charset = loaded.charset.unwrap();
                assert_eq!(encode(loaded.text.as_bytes(), charset).as_ref(), Ok(bytes), "{name}");
            }
        }
    }

    #[test]
    fn legacy_and_utf16_text_is_read_correctly() {
        let fixtures = fixtures();
        let text = |name: &str| load(fixtures[name].clone(), None).text;
        assert_eq!(text("windows-1252.txt"), "caf\u{e9} \u{201c}quoted\u{201d}\r\n");
        assert_eq!(text("utf16be-bom-lf.txt"), "one\ntwo \u{1f600}\n");
        assert!(text("windows-1251.txt").starts_with("\u{41f}\u{440}\u{438}\u{432}\u{435}\u{442}"));
        assert!(text("koi8-r.txt").starts_with("\u{41f}\u{440}\u{438}\u{432}\u{435}\u{442}"));
        assert!(text("shift-jis.txt").starts_with("\u{3053}\u{3093}\u{306b}\u{3061}\u{306f}"));
    }

    #[test]
    fn a_chosen_encoding_wins_over_detection() {
        let windows_1251 = Charset::named("windows-1251", false);
        let loaded = load(b"caf\xE9\n".to_vec(), windows_1251);
        assert_eq!(loaded.text, "caf\u{439}\n");
        assert_eq!(loaded.read_only, None);

        // Not valid UTF-8, so it can be read but not edited.
        let loaded = load(b"caf\xE9\n".to_vec(), Charset::named("UTF-8", false));
        assert_eq!(loaded.text, "caf\u{fffd}\n");
        assert_eq!(describe(&loaded), "not valid UTF-8");
    }

    #[test]
    fn text_the_editor_should_never_send_is_rejected() {
        let utf8 = Charset::named("UTF-8", false).unwrap();
        assert_eq!(encode(b"\xFF", utf8), Err(EncodeError::InvalidText));
    }

    #[test]
    fn a_character_that_cannot_be_saved_is_reported_by_line_and_column() {
        let charset = Charset::named("windows-1252", false).unwrap();
        for (first, second) in [("\n", "\n"), ("\r\n", "\r\n"), ("\r", "\r"), ("\r", "\r\n"), ("\n", "\r")] {
            let text = format!("one{first}two{second}caf\u{e9} \u{142}\n");
            let error = encode(text.as_bytes(), charset);
            assert_eq!(error, Err(EncodeError::Unmappable { line: 3, column: 6 }), "{text:?}");
        }
    }
}
