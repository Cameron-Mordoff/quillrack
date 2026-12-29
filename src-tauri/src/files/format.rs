//! Decides whether a file can be edited without damaging it, and turns editor text back into bytes.

use serde::Serialize;

use super::charset::{self, Charset};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LineEnding {
    Lf,
    Crlf,
}

impl LineEnding {
    /// Used when a file has no line breaks to copy.
    const NATIVE: Self = if cfg!(windows) { Self::Crlf } else { Self::Lf };
}

/// Everything needed to turn the editor's text back into the file's bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextFormat {
    pub charset: Charset,
    pub line_ending: LineEnding,
}

/// Why a file is opened read-only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum ReadOnlyReason {
    #[error("this looks like a binary file")]
    Binary,
    /// Also covers valid text that would come back as different bytes.
    #[error("parts of this file are not valid {}", .0.name())]
    NotReversible(Charset),
    #[error("mixed line endings are not supported yet")]
    MixedLineEndings,
    #[error("old Mac (CR) line endings are not supported yet")]
    LoneCarriageReturn,
}

/// A file as the editor gets it.
pub struct Loaded {
    /// Without the BOM, and with the file's own line breaks. The editor normalizes those.
    pub text: String,
    /// `None` for binary files.
    pub charset: Option<Charset>,
    pub format: Result<TextFormat, ReadOnlyReason>,
}

/// Uses the encoding the user chose, or else works it out.
pub fn load(bytes: Vec<u8>, chosen: Option<Charset>) -> Loaded {
    let charset = match chosen {
        Some(chosen) => Some(chosen.for_file(&bytes)),
        None => charset::detect(&bytes),
    };
    let Some(charset) = charset else {
        let text = String::from_utf8_lossy(&bytes).into_owned();
        return Loaded { text, charset: None, format: Err(ReadOnlyReason::Binary) };
    };
    match charset::decode(bytes, charset) {
        Err(text) => {
            Loaded { text, charset: Some(charset), format: Err(ReadOnlyReason::NotReversible(charset)) }
        }
        Ok(text) => {
            let format = if text.contains('\0') {
                Err(ReadOnlyReason::Binary)
            } else {
                line_ending(&text).map(|line_ending| TextFormat { charset, line_ending })
            };
            Loaded { text, charset: Some(charset), format }
        }
    }
}

fn line_ending(text: &str) -> Result<LineEnding, ReadOnlyReason> {
    let (mut lf, mut crlf) = (false, false);
    let mut previous = 0u8;
    for &byte in text.as_bytes() {
        match byte {
            b'\n' if previous == b'\r' => crlf = true,
            b'\n' => lf = true,
            _ if previous == b'\r' => return Err(ReadOnlyReason::LoneCarriageReturn),
            _ => {}
        }
        previous = byte;
    }
    match (lf, crlf) {
        _ if previous == b'\r' => Err(ReadOnlyReason::LoneCarriageReturn),
        (true, true) => Err(ReadOnlyReason::MixedLineEndings),
        (true, false) => Ok(LineEnding::Lf),
        (false, true) => Ok(LineEnding::Crlf),
        (false, false) => Ok(LineEnding::NATIVE),
    }
}

/// Why editor text could not be turned into file bytes.
#[derive(Debug, PartialEq, Eq)]
pub enum EncodeError {
    /// The editor always sends UTF-8 with `\n`. Anything else would not round-trip.
    InvalidText,
    /// Counted from 1, in characters.
    Unmappable { line: usize, column: usize },
}

pub fn encode(text: &[u8], format: TextFormat) -> Result<Vec<u8>, EncodeError> {
    let text = std::str::from_utf8(text).map_err(|_| EncodeError::InvalidText)?;
    if text.contains('\r') {
        return Err(EncodeError::InvalidText);
    }
    let with_crlf;
    let text = match format.line_ending {
        LineEnding::Lf => text,
        LineEnding::Crlf => {
            with_crlf = text.replace('\n', "\r\n");
            &with_crlf
        }
    };
    charset::encode(text, format.charset).map_err(|position| {
        let before = &text[..position];
        let line_start = before.rfind('\n').map_or(0, |at| at + 1);
        EncodeError::Unmappable {
            line: before.matches('\n').count() + 1,
            column: before[line_start..].chars().count() + 1,
        }
    })
}

#[cfg(test)]
pub mod tests {
    use std::{collections::BTreeMap, fs, path::Path};

    use super::*;

    /// What the editor does to text: normalize line breaks to `\n`.
    pub fn as_editor_text(text: &str) -> Vec<u8> {
        text.replace("\r\n", "\n").replace('\r', "\n").into_bytes()
    }

    pub fn fixtures() -> BTreeMap<String, Vec<u8>> {
        let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test-fixtures");
        let entries = fs::read_dir(folder).unwrap().map(|entry| entry.unwrap());
        entries.map(|e| (e.file_name().into_string().unwrap(), fs::read(e.path()).unwrap())).collect()
    }

    /// Encoding, BOM and line ending, or the start of the reason for opening read-only.
    fn describe(loaded: &Loaded) -> String {
        match loaded.format {
            Ok(TextFormat { charset, line_ending }) => {
                format!("{}{} {line_ending:?}", charset.name(), if charset.bom { " BOM" } else { "" })
            }
            Err(ReadOnlyReason::NotReversible(charset)) => format!("not valid {}", charset.name()),
            Err(reason) => format!("{reason:?}"),
        }
    }

    #[test]
    fn every_fixture_is_classified_and_round_trips() {
        let native = format!("UTF-8 {:?}", LineEnding::NATIVE);
        let expected = BTreeMap::from([
            ("ansi-escapes.txt", "UTF-8 Lf"),
            ("big5.txt", "Big5 Crlf"),
            ("binary.bin", "Binary"),
            ("crcrlf.txt", "LoneCarriageReturn"),
            ("crlf.txt", "UTF-8 Crlf"),
            ("empty.txt", &native),
            ("euc-kr.txt", "EUC-KR Crlf"),
            ("gbk.txt", "GBK Crlf"),
            // Same Russian letters as KOI8-R. The detector reports only this one of the two.
            ("koi8-r.txt", "KOI8-U Lf"),
            ("lf.txt", "UTF-8 Lf"),
            ("lone-cr.txt", "LoneCarriageReturn"),
            ("mixed-endings.txt", "MixedLineEndings"),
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
            ("utf32le-bom.txt", "Binary"),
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
            if let Ok(format) = loaded.format {
                assert_eq!(encode(&as_editor_text(&loaded.text), format).as_ref(), Ok(bytes), "{name}");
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
        assert!(loaded.format.is_ok());

        // Not valid UTF-8, so it can be read but not edited.
        let loaded = load(b"caf\xE9\n".to_vec(), Charset::named("UTF-8", false));
        assert_eq!(loaded.text, "caf\u{fffd}\n");
        assert_eq!(describe(&loaded), "not valid UTF-8");
    }

    #[test]
    fn text_the_editor_should_never_send_is_rejected() {
        let format = load(b"one\n".to_vec(), None).format.unwrap();
        assert_eq!(encode(b"one\r\ntwo", format), Err(EncodeError::InvalidText));
        assert_eq!(encode(b"\xFF", format), Err(EncodeError::InvalidText));
    }

    #[test]
    fn a_character_that_cannot_be_saved_is_reported_by_line_and_column() {
        let charset = Charset::named("windows-1252", false).unwrap();
        for line_ending in [LineEnding::Lf, LineEnding::Crlf] {
            let text = "one\ntwo\ncaf\u{e9} \u{142}\n".as_bytes();
            let error = encode(text, TextFormat { charset, line_ending });
            assert_eq!(error, Err(EncodeError::Unmappable { line: 3, column: 6 }));
        }
    }
}
