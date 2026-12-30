//! Turns file bytes into UTF-8 for the editor, and back into the file's own encoding.

use chardetng::{EncodingDetector, Iso2022JpDetection, Utf8Detection};
use encoding_rs::{
    EncoderResult, Encoding, ISO_2022_JP, REPLACEMENT, UTF_8, UTF_16BE, UTF_16LE, X_USER_DEFINED,
};
use serde::{Deserialize, Serialize};

/// How the characters of a file are stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(into = "Named", try_from = "Named")]
pub struct Charset {
    pub encoding: &'static Encoding,
    pub bom: bool,
}

/// A charset in the recovery files.
#[derive(Serialize, Deserialize)]
struct Named {
    name: String,
    bom: bool,
}

impl From<Charset> for Named {
    fn from(charset: Charset) -> Self {
        Self { name: charset.name().to_owned(), bom: charset.bom }
    }
}

impl TryFrom<Named> for Charset {
    type Error = &'static str;

    fn try_from(Named { name, bom }: Named) -> Result<Self, Self::Error> {
        Self::named(&name, bom).ok_or("unknown encoding")
    }
}

/// UTF-8 without a BOM, for new files.
impl Default for Charset {
    fn default() -> Self {
        Self { encoding: UTF_8, bom: false }
    }
}

impl Charset {
    /// Finds an encoding by the exact name the interface uses. Only Unicode files can have a BOM.
    pub fn named(name: &str, bom: bool) -> Option<Self> {
        // The first two are not real encodings, and ISO-2022-JP text does not always come back the same.
        let unsupported = [REPLACEMENT, X_USER_DEFINED, ISO_2022_JP];
        let encoding = Encoding::for_label(name.as_bytes())?;
        let known = encoding.name() == name && !unsupported.contains(&encoding);
        known.then_some(Self { encoding, bom: bom && !bom_of(encoding).is_empty() })
    }

    /// The same encoding for these bytes, with a BOM only if they start with one.
    pub fn for_file(self, bytes: &[u8]) -> Self {
        let bom = bom_of(self.encoding);
        Self { bom: !bom.is_empty() && bytes.starts_with(bom), ..self }
    }

    pub fn name(self) -> &'static str {
        self.encoding.name()
    }

    fn bom_bytes(self) -> &'static [u8] {
        if self.bom { bom_of(self.encoding) } else { &[] }
    }
}

fn bom_of(encoding: &'static Encoding) -> &'static [u8] {
    match encoding {
        e if e == UTF_8 => b"\xEF\xBB\xBF",
        e if e == UTF_16LE => b"\xFF\xFE",
        e if e == UTF_16BE => b"\xFE\xFF",
        _ => &[],
    }
}

/// Works out the encoding: a BOM, then UTF-16 without one, then UTF-8, then a guess.
/// Returns `None` for files that do not look like text.
pub fn detect(bytes: &[u8]) -> Option<Charset> {
    if let Some((encoding, _)) = Encoding::for_bom(bytes) {
        return Some(Charset { encoding, bom: true });
    }
    let plain = |encoding| Some(Charset { encoding, bom: false });
    if bytes.contains(&0) {
        return utf16_without_bom(bytes).and_then(plain);
    }
    match std::str::from_utf8(bytes) {
        Ok(_) => plain(UTF_8),
        Err(_) if bytes.iter().any(|&byte| is_binary_control(byte.into())) => None,
        Err(error) => plain(guess(bytes, error.valid_up_to())),
    }
}

/// Control characters that text files do not contain. Logs do use backspace, form feed and escape.
fn is_binary_control(character: char) -> bool {
    character < ' ' && !matches!(character, '\t' | '\n' | '\r' | '\x08' | '\x0C' | '\x1B')
}

/// Basic Latin letters, spaces and line breaks have a zero byte in UTF-16: second in LE, first in BE.
/// Binary files have zeros too, so the result must also be valid UTF-16 that reads as text.
fn utf16_without_bom(bytes: &[u8]) -> Option<&'static Encoding> {
    let sample = &bytes[..bytes.len().min(64 * 1024)];
    let zeros = |first| sample.iter().skip(first).step_by(2).filter(|&&byte| byte == 0).count();
    let encoding = if zeros(1) > zeros(0) { UTF_16LE } else { UTF_16BE };
    let text = encoding.decode_without_bom_handling_and_without_replacement(bytes)?;
    (!text.chars().any(is_binary_control)).then_some(encoding)
}

/// `valid_up_to` is where the file stops being UTF-8, so the telling bytes are right after it.
fn guess(bytes: &[u8], valid_up_to: usize) -> &'static Encoding {
    const BEFORE: usize = 64 * 1024;
    const LENGTH: usize = 4 * 1024 * 1024;
    // Starting after a line break never cuts a character in half.
    let line = bytes[..valid_up_to].iter().rposition(|&byte| byte == b'\n').map_or(0, |at| at + 1);
    let start = line.max(valid_up_to.saturating_sub(BEFORE));
    let end = bytes.len().min(start + LENGTH);

    let mut detector = EncodingDetector::new(Iso2022JpDetection::Deny);
    detector.feed(&bytes[start..end], end == bytes.len());
    detector.guess(None, Utf8Detection::Deny)
}

/// Returns the text if encoding it again gives exactly the same bytes.
/// Otherwise returns a version that is only good for reading, with U+FFFD for what is invalid.
pub fn decode(mut bytes: Vec<u8>, charset: Charset) -> Result<String, String> {
    let bom = charset.bom_bytes().len();
    if charset.encoding == UTF_8 {
        // Reuses the memory, because this is the usual case and files can be large.
        bytes.drain(..bom);
        return String::from_utf8(bytes)
            .map_err(|error| String::from_utf8_lossy(error.as_bytes()).into_owned());
    }
    let body = &bytes[bom..];
    let exact = charset.encoding.decode_without_bom_handling_and_without_replacement(body);
    match exact {
        Some(text) if encode(&text, charset).is_ok_and(|again| again == bytes) => Ok(text.into_owned()),
        _ => Err(charset.encoding.decode_without_bom_handling(body).0.into_owned()),
    }
}

/// Fails with the position of the first character that this encoding cannot store.
pub fn encode(text: &str, charset: Charset) -> Result<Vec<u8>, usize> {
    let mut out = charset.bom_bytes().to_vec();
    let encoding = charset.encoding;
    if encoding == UTF_8 {
        out.extend_from_slice(text.as_bytes());
    } else if encoding == UTF_16LE {
        out.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
    } else if encoding == UTF_16BE {
        out.extend(text.encode_utf16().flat_map(u16::to_be_bytes));
    } else {
        let (bytes, _, unmappable) = encoding.encode(text);
        if unmappable {
            return Err(first_unmappable(text, encoding));
        }
        // Some encoders quietly swap a character for a similar one: Shift_JIS turns a yen sign into `\`.
        let back = encoding.decode_without_bom_handling(&bytes).0;
        if back != text {
            let same = text.bytes().zip(back.bytes()).take_while(|(a, b)| a == b).count();
            return Err(text.floor_char_boundary(same));
        }
        out.extend_from_slice(&bytes);
    }
    Ok(out)
}

fn first_unmappable(text: &str, encoding: &'static Encoding) -> usize {
    let mut encoder = encoding.new_encoder();
    let mut unused = [0; 4096];
    let mut position = 0;
    loop {
        let rest = &text[position..];
        let (result, read, _) = encoder.encode_from_utf8_without_replacement(rest, &mut unused, true);
        position += read;
        match result {
            EncoderResult::Unmappable(character) => return position - character.len_utf8(),
            EncoderResult::OutputFull => {}
            EncoderResult::InputEmpty => return position,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn charset(name: &str) -> Charset {
        Charset::named(name, false).unwrap()
    }

    #[test]
    fn names_are_exact_and_only_unicode_gets_a_bom() {
        assert!(Charset::named("UTF-16LE", true).unwrap().bom);
        assert!(!Charset::named("windows-1252", true).unwrap().bom);
        for name in ["latin1", "utf-8", "ISO-2022-JP", "replacement", "x-user-defined", ""] {
            assert_eq!(Charset::named(name, false), None, "{name}");
        }
    }

    #[test]
    fn a_character_the_encoding_does_not_have_is_found() {
        assert_eq!(encode("caf\u{e9} \u{142}", charset("windows-1252")), Err(6));
        // Far enough in to need more than one buffer.
        let long = format!("{}\u{142}", "a".repeat(10_000));
        assert_eq!(encode(&long, charset("windows-1252")), Err(10_000));
    }

    #[test]
    fn a_character_the_encoder_would_swap_is_refused() {
        assert_eq!(encode("100 \u{a5}", charset("Shift_JIS")), Err(4));
    }

    #[test]
    fn a_wrong_choice_can_look_wrong_but_never_changes_bytes() {
        let every_high_byte: Vec<u8> = (0x80..=0xFF).collect();
        for name in
            ["windows-1252", "windows-1250", "windows-1251", "KOI8-R", "IBM866", "Shift_JIS", "GBK", "Big5"]
        {
            if let Ok(text) = decode(every_high_byte.clone(), charset(name)) {
                assert_eq!(encode(&text, charset(name)).as_ref(), Ok(&every_high_byte), "{name}");
            }
        }
        // This one has a character for every byte, so it must always work.
        assert!(decode(every_high_byte, charset("windows-1252")).is_ok());
    }

    #[test]
    fn binary_files_are_not_text() {
        assert_eq!(detect(b"\x7FELF\x02\x01\x01\0\0\0\0\0"), None);
        assert_eq!(detect(b"\x89PNG\r\n\x1A\n\0\0\0\rIHDR"), None);
        assert_eq!(detect(b"\x01\0\x02\0\x03\0"), None);
        assert_eq!(detect(b"caf\xE9 \x01"), None);
    }

    #[test]
    fn a_late_first_accent_is_still_used_for_the_guess() {
        let mut bytes = b"plain ".repeat(1_000_000);
        bytes.extend_from_slice(b"\nd\xE9j\xE0 vu, caf\xE9 cr\xE8me\n");
        assert_eq!(detect(&bytes).unwrap().name(), "windows-1252");
    }
}
