//! Decides whether a file can be edited without damaging it, and turns editor text back into bytes.

use serde::Serialize;

const BOM: &[u8] = b"\xEF\xBB\xBF";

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextFormat {
    pub bom: bool,
    pub line_ending: LineEnding,
}

/// Why a file is opened read-only. Phase 1 adds real support for most of these.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum ReadOnlyReason {
    #[error("UTF-16 is not supported yet")]
    Utf16,
    #[error("not valid UTF-8")]
    NotUtf8,
    /// UTF-16 without a BOM is valid UTF-8 with NULs. Editing it as UTF-8 would corrupt it.
    #[error("contains NUL characters, so it may be binary or UTF-16")]
    ContainsNul,
    #[error("mixed line endings are not supported yet")]
    MixedLineEndings,
    #[error("old Mac (CR) line endings are not supported yet")]
    LoneCarriageReturn,
}

pub fn inspect(bytes: &[u8]) -> Result<TextFormat, ReadOnlyReason> {
    if bytes.starts_with(b"\xFF\xFE") || bytes.starts_with(b"\xFE\xFF") {
        return Err(ReadOnlyReason::Utf16);
    }
    if std::str::from_utf8(bytes).is_err() {
        return Err(ReadOnlyReason::NotUtf8);
    }

    let (mut lf, mut crlf) = (false, false);
    let mut previous = 0u8;
    for &byte in bytes {
        match byte {
            0 => return Err(ReadOnlyReason::ContainsNul),
            b'\n' if previous == b'\r' => crlf = true,
            b'\n' => lf = true,
            _ if previous == b'\r' => return Err(ReadOnlyReason::LoneCarriageReturn),
            _ => {}
        }
        previous = byte;
    }
    if previous == b'\r' {
        return Err(ReadOnlyReason::LoneCarriageReturn);
    }

    let line_ending = match (lf, crlf) {
        (true, true) => return Err(ReadOnlyReason::MixedLineEndings),
        (true, false) => LineEnding::Lf,
        (false, true) => LineEnding::Crlf,
        (false, false) => LineEnding::NATIVE,
    };
    Ok(TextFormat { bom: bytes.starts_with(BOM), line_ending })
}

/// Turns editor text into file bytes. The editor always sends UTF-8 with `\n` and no BOM.
/// Returns `None` if the text breaks that rule, because saving it would not round-trip.
pub fn encode(text: &[u8], format: TextFormat) -> Option<Vec<u8>> {
    if std::str::from_utf8(text).is_err() || text.contains(&b'\r') {
        return None;
    }
    let mut out = Vec::with_capacity(text.len() + text.len() / 16 + BOM.len());
    if format.bom {
        out.extend_from_slice(BOM);
    }
    match format.line_ending {
        LineEnding::Lf => out.extend_from_slice(text),
        LineEnding::Crlf => {
            for (index, line) in text.split(|&byte| byte == b'\n').enumerate() {
                if index > 0 {
                    out.extend_from_slice(b"\r\n");
                }
                out.extend_from_slice(line);
            }
        }
    }
    Some(out)
}

#[cfg(test)]
pub mod tests {
    use std::{collections::BTreeMap, fs, path::Path};

    use super::*;

    /// What the editor does to a file's bytes: drop the BOM and normalize line breaks to `\n`.
    pub fn as_editor_text(bytes: &[u8]) -> Vec<u8> {
        let text = std::str::from_utf8(bytes.strip_prefix(BOM).unwrap_or(bytes)).unwrap();
        text.replace("\r\n", "\n").replace('\r', "\n").into_bytes()
    }

    pub fn fixtures() -> BTreeMap<String, Vec<u8>> {
        let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test-fixtures");
        let entries = fs::read_dir(folder).unwrap().map(|entry| entry.unwrap());
        entries.map(|e| (e.file_name().into_string().unwrap(), fs::read(e.path()).unwrap())).collect()
    }

    #[test]
    fn every_fixture_is_classified_and_round_trips() {
        use LineEnding::{Crlf, Lf};
        let editable = |bom, line_ending| Ok(TextFormat { bom, line_ending });
        let expected = BTreeMap::from([
            ("crcrlf.txt", Err(ReadOnlyReason::LoneCarriageReturn)),
            ("crlf.txt", editable(false, Crlf)),
            ("empty.txt", editable(false, LineEnding::NATIVE)),
            ("lf.txt", editable(false, Lf)),
            ("lone-cr.txt", Err(ReadOnlyReason::LoneCarriageReturn)),
            ("mixed-endings.txt", Err(ReadOnlyReason::MixedLineEndings)),
            ("no-final-newline.txt", editable(false, Lf)),
            ("no-newline.txt", editable(false, LineEnding::NATIVE)),
            ("only-newlines.txt", editable(false, Lf)),
            ("unicode.txt", editable(false, Lf)),
            ("utf16le-bom.txt", Err(ReadOnlyReason::Utf16)),
            ("utf16le-no-bom.txt", Err(ReadOnlyReason::ContainsNul)),
            ("utf8-bom-crlf.txt", editable(true, Crlf)),
            ("utf8-bom-lf.txt", editable(true, Lf)),
            ("utf8-double-bom.txt", editable(true, Lf)),
            ("windows-1252.txt", Err(ReadOnlyReason::NotUtf8)),
        ]);

        let fixtures = fixtures();
        // A fixture without an expectation would otherwise go untested.
        assert!(fixtures.keys().map(String::as_str).eq(expected.keys().copied()));
        for (name, bytes) in &fixtures {
            let format = inspect(bytes);
            assert_eq!(format, expected[name.as_str()], "{name}");
            if let Ok(format) = format {
                assert_eq!(encode(&as_editor_text(bytes), format).as_ref(), Some(bytes), "{name}");
            }
        }
    }

    #[test]
    fn text_the_editor_should_never_send_is_rejected() {
        let format = TextFormat { bom: false, line_ending: LineEnding::Lf };
        assert_eq!(encode(b"one\r\ntwo", format), None);
        assert_eq!(encode(b"\xFF", format), None);
    }
}
