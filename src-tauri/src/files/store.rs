//! The open documents. The frontend refers to them only by ID, and gets paths only to show them.

use std::{
    collections::HashMap,
    io,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{
    charset::Charset,
    format::{self, EncodeError, LineEnding, Loaded, ReadOnlyReason},
};
use crate::{
    error::AppError,
    shared::{
        file_access::{FileAccess, ReplaceError, Stamp},
        hex,
    },
};

const MB: u64 = 1024 * 1024;
/// The whole file is held in memory. The chunked viewer for larger files comes later.
const MAX_OPEN_MB: u64 = 256;
/// How many closed files can be opened again, last one first.
const MAX_CLOSED: usize = 20;
/// Many programs save by putting a new file in place of the old one. It can be gone for this long.
const SWAP: Duration = Duration::from_millis(200);
/// After reading a changed file, `check` leaves it alone for this many times as long. Otherwise a large
/// log that keeps growing would be read all the time.
const REST: u32 = 10;

type Hash = [u8; 32];

struct OpenDocument {
    /// `None` until a new file is saved for the first time, and for texts that come with the app.
    path: Option<PathBuf>,
    /// The same without symlinks. Worked out only once, because a network share can be slow or gone.
    real_path: Option<PathBuf>,
    name: String,
    size: usize,
    /// How the next save writes the file. `None` for binary files.
    charset: Option<Charset>,
    /// As it was when the file was opened. The editor keeps track after that.
    line_ending: Option<LineEnding>,
    read_only: Option<ReadOnlyReason>,
    /// How the file on disk is written now. Differs from `charset` between converting and saving.
    charset_on_disk: Option<Charset>,
    /// The version of the file that the text in the editor is based on. Only this one may be replaced
    /// by a save.
    on_disk: Hash,
    /// What `check` compares with. `None` if it has to read the file to be sure.
    stamp: Option<Stamp>,
    /// What another program wrote since then. Waits until the editor shows it, or the user decides to
    /// replace it.
    newer: Option<Box<Newer>>,
    /// When `check` may read the file again.
    rests_until: Option<Instant>,
    /// The encoding that the user picked for this file. A newer version is read the same way.
    chosen: Option<Charset>,
    /// UTF-8 without a BOM. Held only until the editor collects it.
    text: Option<String>,
    /// Unsaved text from before a restart, also only until the editor collects it.
    draft: Option<String>,
    /// For `FileAccess::restore`. Made when it is first needed.
    token: Option<Vec<u8>>,
    /// Keeps a reopened file accessible in the macOS sandbox until the document is closed.
    access: Option<Box<dyn Send>>,
    progress: Progress,
}

struct Newer {
    /// Never used twice, so that an answer always belongs to the version that the user was asked about.
    version: u32,
    document: OpenDocument,
}

/// What happened to the file of an open document.
#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Found {
    /// `newer_text` has the new version.
    Changed { id: u32, version: u32, document: DocumentInfo },
    /// It was deleted or moved, or its drive is not connected.
    Missing { id: u32, has_folder: bool },
    /// It was changed, but the new version cannot be shown.
    Unreadable { id: u32, problem: AppError },
}

/// What `look` found.
enum Seen {
    Same,
    Version(Box<OpenDocument>),
    Missing {
        has_folder: bool,
    },
    Unreadable(AppError),
    /// For example because another program is writing it right now.
    Unknown,
}

/// How far a document from before a restart has come back.
#[derive(Clone, Copy, PartialEq)]
enum Progress {
    /// Nothing was read yet. The rest is what was known before the restart.
    Waiting,
    /// The file could not be read, but the editor has unsaved text for it.
    WithoutFile,
    Done,
}

struct ClosedDocument {
    path: PathBuf,
    real_path: Option<PathBuf>,
    access: Option<Box<dyn Send>>,
    /// For a document that was closed before it was read, and so has no `access`.
    token: Option<Vec<u8>>,
}

/// The unsaved text of a document from before a restart.
pub enum Unsaved {
    None,
    Text(String),
    /// The editor has it already, from an earlier try.
    InEditor,
}

/// What it takes to open a document again after a restart, apart from unsaved text.
#[derive(Clone, Serialize, Deserialize)]
pub struct SavedDocument {
    name: String,
    /// How the next save writes it.
    charset: Option<Charset>,
    /// `None` for new files.
    file: Option<SavedFile>,
}

#[derive(Clone, Serialize, Deserialize)]
struct SavedFile {
    /// For `FileAccess::restore`. The path alone is not enough in the macOS sandbox.
    #[serde(with = "hex")]
    token: Vec<u8>,
    /// Only to show it. The token leads to the file.
    path: String,
    /// To notice that a file is open already, before it was read again.
    #[serde(default)]
    real_path: Option<String>,
    charset: Option<Charset>,
    #[serde(with = "hex")]
    on_disk: Hash,
}

impl SavedDocument {
    pub fn has_file(&self) -> bool {
        self.file.is_some()
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    /// Only to show it. Empty if there is no file.
    pub fn folder(&self) -> String {
        let folder = self.file.as_ref().and_then(|file| Path::new(&file.path).parent());
        folder.map(|folder| folder.display().to_string()).unwrap_or_default()
    }

    pub fn is_same_file(&self, other: &Self) -> bool {
        matches!((&self.file, &other.file), (Some(one), Some(two)) if one.real_path() == two.real_path())
    }
}

impl SavedFile {
    fn real_path(&self) -> &Path {
        Path::new(self.real_path.as_ref().unwrap_or(&self.path))
    }
}

/// A document from before a restart.
#[derive(Debug)]
pub struct Restored {
    pub info: DocumentInfo,
    /// Whether `take_text` has the text that is on disk.
    pub has_file_text: bool,
    /// Something the user has to know about it.
    pub problem: Option<AppError>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentInfo {
    pub id: u32,
    pub name: String,
    /// Only to show it. `None` if there is no file.
    pub folder: Option<String>,
    pub size: usize,
    pub encoding: Option<&'static str>,
    pub bom: bool,
    pub line_ending: Option<LineEnding>,
    pub read_only: Option<String>,
    pub converted: bool,
    pub is_new: bool,
}

impl OpenDocument {
    /// Without a file, and empty.
    fn new(name: String, charset: Charset) -> Self {
        Self {
            path: None,
            real_path: None,
            name,
            size: 0,
            charset: Some(charset),
            line_ending: Some(LineEnding::NATIVE),
            read_only: None,
            charset_on_disk: Some(charset),
            on_disk: Sha256::digest([]).into(),
            stamp: None,
            newer: None,
            rests_until: None,
            chosen: None,
            text: None,
            draft: None,
            token: None,
            access: None,
            progress: Progress::Done,
        }
    }

    fn info(&self, id: u32) -> DocumentInfo {
        DocumentInfo {
            id,
            name: self.name.clone(),
            folder: self.path.as_ref().and_then(|path| Some(path.parent()?.display().to_string())),
            size: self.size,
            encoding: self.charset.map(Charset::name),
            bom: self.charset.is_some_and(|charset| charset.bom),
            line_ending: self.line_ending,
            read_only: self.read_only.map(|reason| reason.to_string()),
            // An empty new file has nothing to lose, whatever its encoding.
            converted: self.path.is_some() && self.charset != self.charset_on_disk,
            is_new: self.path.is_none() && self.read_only.is_none(),
        }
    }

    fn changed(&self, id: u32) -> Option<Found> {
        let newer = self.newer.as_ref()?;
        Some(Found::Changed { id, version: newer.version, document: newer.document.info(id) })
    }

    fn path(&self) -> Result<&Path, AppError> {
        self.path.as_deref().ok_or(AppError::Unnamed)
    }

    /// The encoding to save in, or an error if the file is open read-only.
    fn editable(&self) -> Result<Charset, AppError> {
        match (self.charset, self.read_only) {
            (Some(charset), None) => Ok(charset),
            _ => Err(AppError::ReadOnly { name: self.name.clone() }),
        }
    }

    /// The bytes to write. The text must already have the line breaks to write.
    fn encode(&self, text: &[u8]) -> Result<Vec<u8>, AppError> {
        let charset = self.editable()?;
        // Until the editor has the text, what it sends belongs to an earlier reading of the file,
        // and could be written in the wrong encoding.
        if self.text.is_some() || self.draft.is_some() || self.progress == Progress::Waiting {
            return Err(AppError::InvalidText);
        }
        format::encode(text, charset).map_err(|error| match error {
            EncodeError::InvalidText => AppError::InvalidText,
            EncodeError::Unmappable { line, column } => {
                AppError::Unmappable { name: self.name.clone(), encoding: charset.name(), line, column }
            }
        })
    }

    /// The file on disk now holds these bytes.
    fn written(&mut self, bytes: &[u8]) {
        self.on_disk = Sha256::digest(bytes).into();
        self.size = bytes.len();
        if self.charset != self.charset_on_disk {
            self.chosen = self.charset;
        }
        self.charset_on_disk = self.charset;
        self.newer = None;
        self.look_closely();
    }

    /// The next `check` reads the file, whatever its size and date say.
    fn look_closely(&mut self) {
        self.stamp = None;
        self.rests_until = None;
        if let Some(newer) = &mut self.newer {
            newer.document.stamp = None;
        }
    }

    /// Fails if there is a newer one than the page knows.
    fn take_newer(&mut self, version: u32) -> Result<OpenDocument, AppError> {
        match self.newer.take_if(|newer| newer.version == version) {
            Some(newer) => Ok(newer.document),
            None => Err(AppError::ChangedAgain { name: self.name.clone() }),
        }
    }
}

fn name_of(path: &Path) -> String {
    path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned()
}

fn not_saved(name: &str, error: ReplaceError) -> AppError {
    let name = name.to_owned();
    match error {
        ReplaceError::Unchanged(source) => AppError::Save { name, source },
        ReplaceError::Displaced { kept_at, source } => AppError::Displaced { name, kept_at, source },
    }
}

#[derive(Default)]
struct Open {
    last_id: u32,
    last_version: u32,
    documents: HashMap<u32, OpenDocument>,
    closed: Vec<ClosedDocument>,
}

impl Open {
    fn get(&self, id: u32) -> Result<&OpenDocument, AppError> {
        self.documents.get(&id).ok_or(AppError::NotOpen)
    }

    fn get_mut(&mut self, id: u32) -> Result<&mut OpenDocument, AppError> {
        self.documents.get_mut(&id).ok_or(AppError::NotOpen)
    }

    fn find(&self, real_path: &Path) -> Option<DocumentInfo> {
        self.find_by(|it| it.real_path.as_deref() == Some(real_path))
    }

    fn find_by(&self, wanted: impl Fn(&OpenDocument) -> bool) -> Option<DocumentInfo> {
        let (id, document) = self.documents.iter().find(|(_, it)| wanted(it))?;
        Some(document.info(*id))
    }

    fn insert(&mut self, document: OpenDocument) -> DocumentInfo {
        self.last_id += 1;
        let info = document.info(self.last_id);
        self.documents.insert(self.last_id, document);
        info
    }
}

pub struct Documents {
    access: Box<dyn FileAccess>,
    open: Mutex<Open>,
}

impl Documents {
    pub fn new(access: Box<dyn FileAccess>) -> Self {
        Self { access, open: Mutex::default() }
    }

    /// If another thread panicked while holding the lock, the documents are still the user's.
    fn lock(&self) -> MutexGuard<'_, Open> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// An empty document without a file.
    pub fn create(&self, name: String, charset: Charset, line_ending: LineEnding) -> DocumentInfo {
        let line_ending = Some(line_ending);
        self.lock().insert(OpenDocument { line_ending, ..OpenDocument::new(name, charset) })
    }

    /// The same with what is usual.
    #[cfg(test)]
    pub fn create_plain(&self, name: &str) -> DocumentInfo {
        self.create(name.to_owned(), Charset::default(), LineEnding::NATIVE)
    }

    /// A text that comes with the app, to read only. Like `open`, this never opens it twice.
    pub fn open_built_in(&self, name: &str, text: &str) -> DocumentInfo {
        let mut open = self.lock();
        let is_open = |it: &OpenDocument| it.read_only == Some(ReadOnlyReason::BuiltIn) && it.name == name;
        if let Some(info) = open.find_by(is_open) {
            return info;
        }
        let Loaded { text: loaded, charset, line_ending, .. } = format::load(text.into(), None);
        open.insert(OpenDocument {
            size: text.len(),
            charset,
            line_ending,
            read_only: Some(ReadOnlyReason::BuiltIn),
            text: Some(loaded),
            ..OpenDocument::new(name.to_owned(), Charset::default())
        })
    }

    /// If the file is already open, this returns that document, and there is no text to collect.
    pub fn open(&self, path: &Path) -> Result<DocumentInfo, AppError> {
        self.open_with(path, None)
    }

    /// A token for `reopen`, to keep until the next start.
    // Only the sandbox check and the tests use this pair.
    #[cfg_attr(not(feature = "harness"), allow(dead_code))]
    pub fn remember(&self, id: u32) -> Result<Vec<u8>, AppError> {
        let open = self.lock();
        self.access.remember(open.get(id)?.path()?).map_err(|source| AppError::Reopen { source })
    }

    /// Opens a file from an earlier run. Also returns a new token if the old one is out of date.
    #[cfg_attr(not(feature = "harness"), allow(dead_code))]
    pub fn reopen(&self, token: &[u8]) -> Result<(DocumentInfo, Option<Vec<u8>>), AppError> {
        let restored = self.access.restore(token).map_err(|source| AppError::Reopen { source })?;
        let info = self.open_with(&restored.path, restored.access)?;
        let token = restored.stale.then(|| self.remember(info.id)).transpose()?;
        Ok((info, token))
    }

    /// Opens a file that was open before, maybe before a restart. Like `open`, this never opens it twice.
    pub fn open_again(&self, saved: &SavedDocument) -> Result<DocumentInfo, AppError> {
        let file = saved.file.as_ref().ok_or(AppError::Unnamed)?;
        // Before reading, so that a file on a share that is gone is still found if it is open.
        if let Some(info) = self.lock().find(file.real_path()) {
            return Ok(info);
        }
        let document = self.read_again(file)?;
        let mut open = self.lock();
        // A bookmark on a Mac also finds a file that was moved, and that one may be open.
        let is_open = document.real_path.as_deref().and_then(|path| open.find(path));
        Ok(is_open.unwrap_or_else(|| open.insert(document)))
    }

    /// False if the folder of the file is gone too, for example because its drive is not connected.
    pub fn has_folder(&self, saved: &SavedDocument) -> bool {
        saved.file.as_ref().is_some_and(|file| self.access.has_folder(Path::new(&file.path)))
    }

    fn open_with(&self, path: &Path, access: Option<Box<dyn Send>>) -> Result<DocumentInfo, AppError> {
        // Before reading, so that opening a file twice costs nothing. Not while holding the lock: see `save`.
        let real_path = self.access.real_path(path);
        if let Some(info) = self.lock().find(&real_path) {
            return Ok(info);
        }
        let document = self.read(path, None, access)?;
        Ok(self.lock().insert(document))
    }

    /// Opens the file that was closed last and is not open again. Returns nothing if there is none.
    pub fn reopen_closed(&self) -> Result<Option<DocumentInfo>, AppError> {
        loop {
            let mut open = self.lock();
            let Some(closed) = open.closed.pop() else { return Ok(None) };
            if closed.real_path.as_deref().is_some_and(|path| open.find(path).is_some()) {
                continue;
            }
            drop(open);
            if let Some(restored) = closed.token.and_then(|token| self.access.restore(&token).ok()) {
                return self.open_with(&restored.path, restored.access).map(Some);
            }
            return self.open_with(&closed.path, closed.access).map(Some);
        }
    }

    /// Without a chosen encoding, it is worked out from the contents.
    fn read(
        &self,
        path: &Path,
        chosen: Option<Charset>,
        access: Option<Box<dyn Send>>,
    ) -> Result<OpenDocument, AppError> {
        let name = name_of(path);
        let failed = |source| match source {
            // The system would only say that access is denied.
            _ if self.access.is_folder(path) => AppError::Folder { name: name.clone() },
            source => AppError::Open { name: name.clone(), source },
        };

        // Before reading, so that a change during it is noticed later.
        let stamp = self.access.stamp(path).map_err(failed)?;
        let size_mb = stamp.size.div_ceil(MB);
        if size_mb > MAX_OPEN_MB {
            return Err(AppError::TooLarge { name, size_mb, limit_mb: MAX_OPEN_MB });
        }
        let bytes = self.access.read(path).map_err(failed)?;
        let (size, on_disk) = (bytes.len(), Sha256::digest(&bytes).into());
        let Loaded { text, charset, line_ending, read_only } = format::load(bytes, chosen);
        Ok(OpenDocument {
            path: Some(path.to_path_buf()),
            real_path: Some(self.access.real_path(path)),
            name,
            size,
            charset,
            line_ending,
            read_only,
            charset_on_disk: charset,
            on_disk,
            stamp: Some(stamp),
            newer: None,
            rests_until: None,
            chosen,
            text: Some(text),
            draft: None,
            token: None,
            access,
            progress: Progress::Done,
        })
    }

    /// Finds out if another program has changed or deleted the file since the editor got its text.
    /// Returns nothing if not, or if that cannot be said right now. Can take long on a network share,
    /// but holds up nothing else.
    pub fn check(&self, id: u32) -> Option<Found> {
        let (path, on_disk, known, chosen) = {
            let open = self.lock();
            let document = open.get(id).ok()?;
            if document.progress != Progress::Done {
                return None;
            }
            if document.rests_until.is_some_and(|until| Instant::now() < until) {
                return document.changed(id);
            }
            let known = document.newer.as_ref().map_or(document.stamp, |newer| newer.document.stamp);
            (document.path.clone()?, document.on_disk, known, document.chosen)
        };
        let started = Instant::now();
        let seen = self.look(&path, known, chosen);

        let mut open = self.lock();
        let version = open.last_version + 1;
        let document = open.get_mut(id).ok()?;
        if document.on_disk != on_disk || document.path.as_ref() != Some(&path) {
            // It was saved meanwhile, so what was seen may be out of date.
            return None;
        }
        match seen {
            Seen::Same | Seen::Unknown => {}
            Seen::Missing { has_folder } => return Some(Found::Missing { id, has_folder }),
            Seen::Unreadable(problem) => return Some(Found::Unreadable { id, problem }),
            Seen::Version(seen) => {
                document.rests_until = Some(Instant::now() + started.elapsed() * REST);
                match &mut document.newer {
                    // Only the date is new, or another program has undone its change.
                    newer if seen.on_disk == on_disk => {
                        *newer = None;
                        document.stamp = seen.stamp;
                    }
                    Some(newer) if newer.document.on_disk == seen.on_disk => {
                        newer.document.stamp = seen.stamp;
                    }
                    newer => {
                        *newer = Some(Box::new(Newer { version, document: *seen }));
                        open.last_version = version;
                    }
                }
            }
        }
        open.get(id).ok()?.changed(id)
    }

    fn look(&self, path: &Path, known: Option<Stamp>, chosen: Option<Charset>) -> Seen {
        let mut stamp = self.access.stamp(path);
        let is_missing = |stamp: &io::Result<Stamp>| matches!(stamp, Err(error) if error.kind() == io::ErrorKind::NotFound);
        if is_missing(&stamp) {
            thread::sleep(SWAP);
            stamp = self.access.stamp(path);
        }
        if is_missing(&stamp) {
            return Seen::Missing { has_folder: self.access.has_folder(path) };
        }
        match stamp {
            Ok(stamp) if Some(stamp) == known => return Seen::Same,
            Ok(_) => {}
            Err(_) => return Seen::Unknown,
        }
        let mut read = self.read(path, chosen, None);
        if chosen.is_some() && read.as_ref().is_ok_and(|document| document.read_only.is_some()) {
            // The other program writes a different encoding.
            read = self.read(path, None, None);
        }
        match read {
            Ok(document) => Seen::Version(Box::new(document)),
            Err(error @ AppError::TooLarge { .. }) => Seen::Unreadable(error),
            Err(_) => Seen::Unknown,
        }
    }

    /// The text that `check` found. The document stays as it is until `accept_newer`.
    pub fn newer_text(&self, id: u32, version: u32) -> Result<String, AppError> {
        let open = self.lock();
        let document = open.get(id)?;
        let newer = document.newer.as_ref().filter(|newer| newer.version == version);
        let text = newer.and_then(|newer| newer.document.text.clone());
        text.ok_or_else(|| AppError::ChangedAgain { name: document.name.clone() })
    }

    /// The editor shows the newer version now, so what it sends from now on is based on that.
    pub fn accept_newer(&self, id: u32, version: u32) -> Result<(), AppError> {
        let mut open = self.lock();
        let document = open.get_mut(id)?;
        let newer = document.take_newer(version)?;
        *document = OpenDocument {
            text: None,
            access: document.access.take(),
            rests_until: document.rests_until,
            ..newer
        };
        Ok(())
    }

    /// The user wants to replace the newer version with the text in the editor. The next save does it.
    pub fn keep_mine(&self, id: u32, version: u32) -> Result<DocumentInfo, AppError> {
        let mut open = self.lock();
        let document = open.get_mut(id)?;
        let newer = document.take_newer(version)?;
        document.on_disk = newer.on_disk;
        document.stamp = newer.stamp;
        document.charset_on_disk = newer.charset_on_disk;
        Ok(document.info(id))
    }

    /// Reads the file again as another encoding. Unsaved changes in the editor are lost,
    /// so the frontend must not ask for this while there are any.
    pub fn reopen_as(&self, id: u32, charset: Charset) -> Result<DocumentInfo, AppError> {
        let path = self.lock().get(id)?.path()?.to_path_buf();
        // The old document stays as it is if this fails.
        let mut fresh = self.read(&path, Some(charset), None)?;
        let mut open = self.lock();
        let document = open.get_mut(id)?;
        fresh.access = document.access.take();
        *document = fresh;
        Ok(document.info(id))
    }

    /// Changes how the next save writes the file. Nothing on disk changes until then.
    pub fn convert(&self, id: u32, charset: Charset) -> Result<DocumentInfo, AppError> {
        let mut open = self.lock();
        let document = open.get_mut(id)?;
        document.editable()?;
        document.charset = Some(charset);
        Ok(document.info(id))
    }

    pub fn take_text(&self, id: u32) -> Result<String, AppError> {
        let mut open = self.lock();
        open.get_mut(id)?.text.take().ok_or(AppError::NotOpen)
    }

    pub fn take_draft(&self, id: u32) -> Result<String, AppError> {
        let mut open = self.lock();
        open.get_mut(id)?.draft.take().ok_or(AppError::NotOpen)
    }

    /// What `expect` needs after a restart.
    pub fn saved(&self, id: u32) -> Result<SavedDocument, AppError> {
        let mut open = self.lock();
        let document = open.get_mut(id)?;
        let file = document.path.as_ref().map(|path| SavedFile {
            // Without a token the file cannot be opened again, but its unsaved text still comes back.
            token: document
                .token
                .get_or_insert_with(|| self.access.remember(path).unwrap_or_default())
                .clone(),
            path: path.to_string_lossy().into_owned(),
            real_path: document.real_path.as_ref().and_then(|path| path.to_str()).map(str::to_owned),
            charset: document.charset_on_disk,
            on_disk: document.on_disk,
        });
        Ok(SavedDocument { name: document.name.clone(), charset: document.charset, file })
    }

    /// Adds a document from before a restart without looking at its file, which may be on a share that
    /// takes long to answer. `load` reads it.
    pub fn expect(&self, saved: SavedDocument) -> DocumentInfo {
        let mut document = OpenDocument::new(saved.name, Charset::default());
        document.charset = saved.charset;
        document.progress = Progress::Waiting;
        if let Some(file) = saved.file {
            document.real_path = Some(file.real_path.unwrap_or_else(|| file.path.clone()).into());
            document.path = Some(file.path.into());
            document.line_ending = None;
            document.charset_on_disk = file.charset;
            document.on_disk = file.on_disk;
            document.token = Some(file.token);
        }
        self.lock().insert(document)
    }

    /// Reads a document that `expect` added. Unsaved text always comes back, whatever happened to the
    /// file. Without any, a file that cannot be read is an error. Both can be tried again.
    pub fn load(&self, id: u32, unsaved: Unsaved) -> Result<Restored, AppError> {
        if self.lock().get(id)?.progress == Progress::Done {
            return Err(AppError::NotOpen);
        }
        let SavedDocument { name, charset, file } = self.saved(id)?;
        // Without the lock, because this can take long.
        let (mut document, problem) = match (file, &unsaved) {
            (None, _) => (OpenDocument::new(name, charset.unwrap_or_default()), None),
            (Some(file), Unsaved::None) => (self.read_again(&file)?, None),
            (Some(file), unsaved) => {
                let text = if let Unsaved::Text(text) = unsaved { Some(text.as_str()) } else { None };
                self.read_for_draft(name, charset.unwrap_or_default(), file, text)
            }
        };
        if let Unsaved::Text(text) = unsaved {
            document.draft = Some(text);
        }
        let has_file_text = document.text.is_some();
        let mut open = self.lock();
        // Fails if it was closed meanwhile.
        *open.get_mut(id)? = document;
        Ok(Restored { info: open.get(id)?.info(id), has_file_text, problem })
    }

    /// The file as it is now, or only its place on disk if it cannot be edited any more.
    fn read_for_draft(
        &self,
        name: String,
        charset: Charset,
        file: SavedFile,
        draft: Option<&str>,
    ) -> (OpenDocument, Option<AppError>) {
        let reason = match self.read_again(&file) {
            Ok(OpenDocument { read_only: Some(reason), .. }) => reason.to_string(),
            Ok(mut document) => {
                document.charset = Some(charset);
                // The app may have stopped right after saving this very text.
                let is_saved = || {
                    let bytes = draft.and_then(|draft| format::encode(draft.as_bytes(), charset).ok());
                    bytes.is_some_and(|bytes| document.on_disk == Hash::from(Sha256::digest(bytes)))
                };
                if document.on_disk == file.on_disk || is_saved() {
                    return (document, None);
                }
                // Makes a save refuse to overwrite what is there now, and `check` ask what to do.
                document.on_disk = file.on_disk;
                document.stamp = None;
                return (document, None);
            }
            Err(AppError::Open { source, .. }) => source.to_string(),
            Err(error) => error.to_string(),
        };
        let document = OpenDocument {
            real_path: Some(file.real_path.unwrap_or_else(|| file.path.clone()).into()),
            path: Some(file.path.into()),
            charset_on_disk: file.charset,
            on_disk: file.on_disk,
            token: Some(file.token),
            progress: Progress::WithoutFile,
            ..OpenDocument::new(name.clone(), charset)
        };
        (document, Some(AppError::DraftOnly { name, reason }))
    }

    /// Reads a file from before a restart, in the encoding it had then unless it has changed.
    fn read_again(&self, file: &SavedFile) -> Result<OpenDocument, AppError> {
        let failed = |source| AppError::Open { name: name_of(Path::new(&file.path)), source };
        let found = self.access.restore(&file.token).map_err(failed)?;
        let mut document = self.read(&found.path, None, found.access)?;
        if document.on_disk == file.on_disk && document.charset != file.charset {
            document = self.read(&found.path, file.charset, document.access.take())?;
        }
        document.token = (!found.stale).then(|| file.token.clone());
        Ok(document)
    }

    /// Returns false if the file already had these exact bytes, in which case nothing is written.
    /// `again` brings back a file that was deleted. If it is there after all, it makes no difference.
    pub fn save(&self, id: u32, text: &[u8], again: bool) -> Result<bool, AppError> {
        // A share that is offline takes many seconds to say so, but only the first time. Nobody else may
        // have to wait for that, least of all what keeps unsaved text safe.
        let path = self.lock().get(id)?.path.clone();
        if let Some(path) = path {
            let _ = self.access.stamp(&path);
        }

        let mut open = self.lock();
        let document = open.get_mut(id)?;
        let bytes = document.encode(text)?;
        let (name, path) = (&document.name, document.path()?);

        if again {
            match self.access.create(path, &bytes) {
                Ok(()) => {
                    document.written(&bytes);
                    document.progress = Progress::Done;
                    return Ok(true);
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(source) => return Err(AppError::Create { name: name.clone(), source }),
            }
        }

        // Check the file itself right before writing, not only every now and then.
        let current = self.access.read(path).map_err(|source| match source.kind() {
            io::ErrorKind::NotFound if self.access.has_folder(path) => {
                AppError::Missing { name: name.clone() }
            }
            io::ErrorKind::NotFound => AppError::MissingFolder { name: name.clone() },
            _ => AppError::Save { name: name.clone(), source },
        })?;
        let is_changed = current != bytes;
        if is_changed {
            if Hash::from(Sha256::digest(&current)) != document.on_disk {
                let name = name.clone();
                document.look_closely();
                return Err(AppError::ChangedOnDisk { name });
            }
            self.access.replace(path, &bytes).map_err(|error| not_saved(name, error))?;
        }
        document.written(&bytes);
        // The file is back, and has the text of the editor.
        document.progress = Progress::Done;
        Ok(is_changed)
    }

    /// The bytes that `save_as` needs. Separate, so a problem shows before the user picks a file.
    pub fn encode(&self, id: u32, text: &[u8]) -> Result<Vec<u8>, AppError> {
        self.lock().get(id)?.encode(text)
    }

    /// The folder and the file name to start the save dialog with.
    pub fn save_as_suggestion(&self, id: u32) -> Result<(Option<PathBuf>, String), AppError> {
        let open = self.lock();
        let document = open.get(id)?;
        Ok(match &document.path {
            Some(path) => (path.parent().map(Path::to_path_buf), document.name.clone()),
            None => (None, format!("{}.txt", document.name)),
        })
    }

    /// Writes to a file the user picked, which is then the document's file. An existing file is
    /// replaced: the system's save dialog has already asked about that.
    pub fn save_as(&self, id: u32, path: &Path, bytes: &[u8]) -> Result<DocumentInfo, AppError> {
        let mut open = self.lock();
        let name = name_of(path);
        let real_path = self.access.real_path(path);
        // Two tabs with one file would overwrite each other's changes.
        if open.find(&real_path).is_some_and(|other| other.id != id) {
            return Err(AppError::OpenElsewhere { name });
        }
        let document = open.get_mut(id)?;
        match self.access.create(path, bytes) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                self.access.replace(path, bytes).map_err(|error| not_saved(&name, error))?;
            }
            result => result.map_err(|source| AppError::Create { name: name.clone(), source })?,
        }
        document.path = Some(path.to_path_buf());
        document.real_path = Some(self.access.real_path(path));
        document.name = name;
        document.access = None;
        document.token = None;
        document.progress = Progress::Done;
        document.written(bytes);
        Ok(document.info(id))
    }

    /// Where the originals are of files whose save was cut off.
    pub fn interrupted_saves(&self) -> Vec<PathBuf> {
        self.access.interrupted_saves()
    }

    pub fn name(&self, id: u32) -> Result<String, AppError> {
        Ok(self.lock().get(id)?.name.clone())
    }

    pub fn is_open(&self, id: u32) -> bool {
        self.lock().documents.contains_key(&id)
    }

    /// For a page that starts again. It opens what it needs.
    pub fn close_all(&self) {
        self.lock().documents.clear();
    }

    pub fn close(&self, id: u32) {
        let mut open = self.lock();
        let Some(document) = open.documents.remove(&id) else { return };
        let Some(path) = document.path else { return };
        if open.closed.len() == MAX_CLOSED {
            open.closed.remove(0);
        }
        // Access goes along, or the macOS sandbox would refuse to open the file again.
        let token = document.token.filter(|_| document.progress == Progress::Waiting);
        open.closed.push(ClosedDocument {
            path,
            real_path: document.real_path,
            access: document.access,
            token,
        });
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, sync::Arc, sync::atomic::AtomicUsize, sync::atomic::Ordering};

    use super::*;
    use crate::{files::format::tests as fixtures, shared::file_access};

    /// Reads the real disk, but refuses every write and counts the attempts.
    struct FullDisk(Arc<AtomicUsize>);

    impl FileAccess for FullDisk {
        fn replace(&self, _: &Path, _: &[u8]) -> Result<(), ReplaceError> {
            self.0.fetch_add(1, Ordering::Relaxed);
            Err(io::Error::from(io::ErrorKind::StorageFull).into())
        }

        fn interrupted_saves(&self) -> Vec<PathBuf> {
            Vec::new()
        }
    }

    fn documents() -> Documents {
        Documents::new(file_access::platform(std::env::temp_dir().join("quillrack-test-backups")))
    }

    fn file_with(contents: &[u8]) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.txt");
        fs::write(&path, contents).unwrap();
        (dir, path)
    }

    /// Opens a file and collects its text, as the editor does.
    fn open_in_editor(documents: &Documents, path: &Path) -> u32 {
        let id = documents.open(path).unwrap().id;
        documents.take_text(id).unwrap();
        id
    }

    #[test]
    fn every_fixture_survives_open_edit_undo_and_save_on_disk() {
        for (name, bytes) in fixtures::fixtures() {
            let (_dir, path) = file_with(&bytes);
            let documents = documents();
            let info = documents.open(&path).unwrap();
            let text = documents.take_text(info.id).unwrap();

            if info.read_only.is_some() {
                assert!(
                    matches!(documents.save(info.id, b"x", false), Err(AppError::ReadOnly { .. })),
                    "{name}"
                );
            } else {
                let text = text.into_bytes();
                // Unedited: same bytes, and no write at all.
                assert!(!documents.save(info.id, &text, false).unwrap(), "{name}");
                // Edited and saved, then undone and saved: back to the original bytes.
                assert!(documents.save(info.id, &[&text[..], b"\nmore"].concat(), false).unwrap(), "{name}");
                assert_ne!(fs::read(&path).unwrap(), bytes, "{name}");
                assert!(documents.save(info.id, &text, false).unwrap(), "{name}");
            }
            assert_eq!(fs::read(&path).unwrap(), bytes, "{name}");
        }
    }

    #[test]
    fn save_refuses_to_overwrite_a_change_made_on_disk() {
        let (_dir, path) = file_with(b"mine\n");
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        fs::write(&path, "theirs\n").unwrap();
        assert!(matches!(documents.save(id, b"edited\n", false), Err(AppError::ChangedOnDisk { .. })));
        assert_eq!(fs::read(&path).unwrap(), b"theirs\n");
    }

    /// The version and the text of what another program wrote.
    fn changed(documents: &Documents, id: u32) -> Option<(u32, String)> {
        // Tests cannot wait until the file may be read again.
        documents.lock().get_mut(id).unwrap().rests_until = None;
        match documents.check(id) {
            None => None,
            Some(Found::Changed { version, .. }) => {
                Some((version, documents.newer_text(id, version).unwrap()))
            }
            Some(found) => panic!("{found:?}"),
        }
    }

    #[test]
    fn a_deleted_file_comes_back_only_if_the_user_wants_that() {
        let (dir, path) = file_with(b"one\n");
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        fs::remove_file(&path).unwrap();
        assert!(matches!(documents.check(id), Some(Found::Missing { has_folder: true, .. })));
        assert!(matches!(documents.save(id, b"two\n", false), Err(AppError::Missing { .. })));
        assert!(!path.exists());
        assert!(documents.save(id, b"two\n", true).unwrap());
        assert_eq!(fs::read(&path).unwrap(), b"two\n");
        assert!(documents.check(id).is_none());

        // If it is there after all, it is protected like any other file.
        fs::write(&path, "theirs\n").unwrap();
        assert!(matches!(documents.save(id, b"mine\n", true), Err(AppError::ChangedOnDisk { .. })));
        assert_eq!(fs::read(&path).unwrap(), b"theirs\n");

        // The folder does not come back.
        fs::remove_dir_all(dir.path()).unwrap();
        assert!(matches!(documents.check(id), Some(Found::Missing { has_folder: false, .. })));
        assert!(matches!(documents.save(id, b"mine\n", false), Err(AppError::MissingFolder { .. })));
        assert!(matches!(documents.save(id, b"mine\n", true), Err(AppError::Create { .. })));
    }

    #[test]
    fn a_change_by_another_program_is_noticed_and_can_be_accepted() {
        let (_dir, path) = file_with(b"one\r\n");
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        assert!(documents.check(id).is_none());

        fs::write(&path, "\u{feff}theirs\n").unwrap();
        let (version, text) = changed(&documents, id).unwrap();
        assert_eq!(text, "theirs\n");
        // The same change again is no news.
        assert_eq!(changed(&documents, id).unwrap().0, version);
        // Until the editor shows it, a save is still based on the old text.
        assert!(matches!(documents.save(id, b"mine\n", false), Err(AppError::ChangedOnDisk { .. })));
        assert_eq!(changed(&documents, id).unwrap().0, version);

        documents.accept_newer(id, version).unwrap();
        assert!(changed(&documents, id).is_none());
        assert!(documents.take_text(id).is_err());
        let info = documents.lock().get(id).unwrap().info(id);
        assert_eq!((info.bom, info.line_ending, info.converted), (true, Some(LineEnding::Lf), false));
        assert!(documents.save(id, b"mine\n", false).unwrap());
        assert_eq!(fs::read(&path).unwrap(), "\u{feff}mine\n".as_bytes());
        assert!(changed(&documents, id).is_none());
    }

    #[test]
    fn keeping_mine_replaces_only_the_version_the_user_was_asked_about() {
        let (_dir, path) = file_with(b"one\n");
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        fs::write(&path, "first\n").unwrap();
        let (first, _) = changed(&documents, id).unwrap();
        fs::write(&path, "second!\n").unwrap();
        let (second, text) = changed(&documents, id).unwrap();
        assert_eq!(text, "second!\n");
        // An answer that comes too late.
        assert!(matches!(documents.keep_mine(id, first), Err(AppError::ChangedAgain { .. })));
        assert!(matches!(documents.accept_newer(id, first), Err(AppError::ChangedAgain { .. })));
        assert!(matches!(documents.newer_text(id, first), Err(AppError::ChangedAgain { .. })));
        assert!(matches!(documents.save(id, b"mine\n", false), Err(AppError::ChangedOnDisk { .. })));

        documents.keep_mine(id, second).unwrap();
        assert!(changed(&documents, id).is_none());
        assert_eq!(fs::read(&path).unwrap(), b"second!\n");
        // One more change, and the answer does not count any more.
        fs::write(&path, "third\n").unwrap();
        assert!(matches!(documents.save(id, b"mine\n", false), Err(AppError::ChangedOnDisk { .. })));
        let (third, _) = changed(&documents, id).unwrap();
        documents.keep_mine(id, third).unwrap();
        assert!(documents.save(id, b"mine\n", false).unwrap());
        assert_eq!(fs::read(&path).unwrap(), b"mine\n");
    }

    #[test]
    fn an_answer_survives_a_restart() {
        let (_dir, path) = file_with(b"one\n");
        let before = documents();
        let id = open_in_editor(&before, &path);
        fs::write(&path, "theirs\n").unwrap();
        // Not answered yet, so it asks again.
        let (after, restored) = restart(&before.saved(id).unwrap(), Some("mine\n"));
        assert!(changed(&after, restored.unwrap().info.id).is_some());

        let (version, _) = changed(&before, id).unwrap();
        before.keep_mine(id, version).unwrap();
        let (after, restored) = restart(&before.saved(id).unwrap(), Some("mine\n"));
        let id = restored.unwrap().info.id;
        assert!(changed(&after, id).is_none());
        after.take_text(id).unwrap();
        after.take_draft(id).unwrap();
        assert!(after.save(id, b"mine\n", false).unwrap());
    }

    #[test]
    fn a_file_with_the_same_contents_is_no_change() {
        let (_dir, path) = file_with(b"one\n");
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        let touch = || {
            let file = fs::OpenOptions::new().write(true).open(&path).unwrap();
            file.set_modified(std::time::SystemTime::now() + Duration::from_secs(60)).unwrap();
        };
        touch();
        assert!(changed(&documents, id).is_none());
        // Another program takes its change back.
        fs::write(&path, "theirs\n").unwrap();
        assert!(changed(&documents, id).is_some());
        fs::write(&path, "one\n").unwrap();
        assert!(changed(&documents, id).is_none());
        assert!(documents.save(id, b"mine\n", false).unwrap());
    }

    #[test]
    fn a_newer_version_is_read_in_the_encoding_the_user_picked() {
        let (_dir, path) = file_with(b"caf\xE9\n");
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        documents.reopen_as(id, Charset::named("windows-1251", false).unwrap()).unwrap();
        documents.take_text(id).unwrap();
        fs::write(&path, b"\xE9 caf\xE9\n").unwrap();
        let (version, text) = changed(&documents, id).unwrap();
        assert_eq!(text, "\u{439} caf\u{439}\n");
        documents.accept_newer(id, version).unwrap();
        fs::write(&path, b"\xE9\n").unwrap();
        assert_eq!(changed(&documents, id).unwrap().1, "\u{439}\n");

        // Also after converting, but not if it does not fit any more.
        let (_dir, path) = file_with(b"one\n");
        let id = open_in_editor(&documents, &path);
        documents.convert(id, Charset::named("UTF-16LE", false).unwrap()).unwrap();
        documents.save(id, b"one\n", false).unwrap();
        fs::write(&path, b"t\0w\0o\0").unwrap();
        assert_eq!(changed(&documents, id).unwrap().1, "two");
        fs::write(&path, b"one").unwrap();
        assert_eq!(changed(&documents, id).unwrap().1, "one");
    }

    #[test]
    fn a_large_file_that_keeps_changing_is_not_read_all_the_time() {
        let (_dir, path) = file_with(b"one\n");
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        fs::write(&path, "first\n").unwrap();
        documents.check(id).unwrap();
        documents.lock().get_mut(id).unwrap().rests_until = Some(Instant::now() + Duration::from_secs(60));
        fs::write(&path, "second!\n").unwrap();
        let Some(Found::Changed { version, .. }) = documents.check(id) else { panic!() };
        assert_eq!(documents.newer_text(id, version).unwrap(), "first\n");
        // A save never relies on that.
        assert!(matches!(documents.save(id, b"mine\n", false), Err(AppError::ChangedOnDisk { .. })));
        let Some(Found::Changed { version, .. }) = documents.check(id) else { panic!() };
        assert_eq!(documents.newer_text(id, version).unwrap(), "second!\n");
    }

    #[test]
    fn a_file_that_became_too_large_says_so() {
        let (_dir, path) = file_with(b"one\n");
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        fs::OpenOptions::new().write(true).open(&path).unwrap().set_len((MAX_OPEN_MB + 1) * MB).unwrap();
        let found = documents.check(id);
        assert!(matches!(found, Some(Found::Unreadable { problem: AppError::TooLarge { .. }, .. })));
    }

    #[test]
    fn a_save_during_a_check_is_not_taken_for_a_change() {
        /// Saves the document while `check` is looking at the file.
        struct SaveMeanwhile(Mutex<Option<Box<dyn FnOnce() + Send>>>);
        impl FileAccess for SaveMeanwhile {
            fn read(&self, path: &Path) -> io::Result<Vec<u8>> {
                let bytes = fs::read(path);
                let save = self.0.lock().unwrap().take();
                if let Some(save) = save {
                    save();
                }
                bytes
            }
            fn replace(&self, path: &Path, contents: &[u8]) -> Result<(), ReplaceError> {
                Ok(fs::write(path, contents)?)
            }
            fn interrupted_saves(&self) -> Vec<PathBuf> {
                Vec::new()
            }
        }
        let (_dir, path) = file_with(b"one\n");
        let access: &'static SaveMeanwhile = Box::leak(Box::new(SaveMeanwhile(Mutex::new(None))));
        struct Shared(&'static SaveMeanwhile);
        impl FileAccess for Shared {
            fn read(&self, path: &Path) -> io::Result<Vec<u8>> {
                self.0.read(path)
            }
            fn replace(&self, path: &Path, contents: &[u8]) -> Result<(), ReplaceError> {
                self.0.replace(path, contents)
            }
            fn interrupted_saves(&self) -> Vec<PathBuf> {
                Vec::new()
            }
        }
        let documents = Arc::new(Documents::new(Box::new(Shared(access))));
        let id = open_in_editor(&documents, &path);
        fs::write(&path, "theirs\n").unwrap();
        let saving = documents.clone();
        *access.0.lock().unwrap() = Some(Box::new(move || {
            // What the check has read is out of date after this.
            let bytes = saving.encode(id, b"mine\n").unwrap();
            let path = saving.lock().get(id).unwrap().path.clone().unwrap();
            saving.save_as(id, &path, &bytes).unwrap();
        }));
        assert!(documents.check(id).is_none());
        assert!(changed(&documents, id).is_none());
        assert_eq!(fs::read(&path).unwrap(), b"mine\n");
    }

    #[test]
    fn only_loaded_files_are_checked() {
        let documents = documents();
        assert!(documents.check(documents.create_plain("Untitled").id).is_none());
        assert!(documents.check(documents.open_built_in("Licenses", "text").id).is_none());
        assert!(documents.check(99).is_none());
        let (_dir, path) = file_with(b"one\n");
        let id = open_in_editor(&documents, &path);
        let saved = documents.saved(id).unwrap();
        documents.close(id);
        fs::write(&path, "theirs\n").unwrap();
        assert!(documents.check(documents.expect(saved).id).is_none());
    }

    #[test]
    fn failed_save_keeps_the_original_and_can_be_retried() {
        let (_dir, path) = file_with(b"old\n");
        let attempts = Arc::new(AtomicUsize::new(0));
        let documents = Documents::new(Box::new(FullDisk(attempts.clone())));
        let id = open_in_editor(&documents, &path);
        for attempt in 1..=2 {
            // The second try must fail for the same reason, not as a false "changed on disk".
            assert!(matches!(documents.save(id, b"new\n", false), Err(AppError::Save { .. })));
            assert_eq!(attempts.load(Ordering::Relaxed), attempt);
        }
        assert_eq!(fs::read(&path).unwrap(), b"old\n");
    }

    #[test]
    fn a_remembered_file_reopens_after_a_save_and_a_restart() {
        let (_dir, path) = file_with(b"one\n");
        let before = documents();
        let id = open_in_editor(&before, &path);
        let token = before.remember(id).unwrap();
        before.save(id, b"two\n", false).unwrap();
        drop(before);

        let after = documents();
        let (info, _) = after.reopen(&token).unwrap();
        assert_eq!(after.take_text(info.id).unwrap(), "two\n");
        assert!(after.save(info.id, b"three\n", false).unwrap());
        assert_eq!(fs::read(&path).unwrap(), b"three\n");
    }

    #[test]
    fn reopening_a_deleted_file_is_an_error() {
        let (_dir, path) = file_with(b"one\n");
        let documents = documents();
        let id = documents.open(&path).unwrap().id;
        let token = documents.remember(id).unwrap();
        documents.close(id);
        fs::remove_file(&path).unwrap();
        assert!(documents.reopen(&token).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn converting_writes_only_on_save_and_can_be_converted_back() {
        let original = b"caf\xE9 \x93x\x94\r\n";
        let (_dir, path) = file_with(original);
        let documents = documents();
        let info = documents.open(&path).unwrap();
        assert_eq!((info.encoding, info.converted), (Some("windows-1252"), false));
        let text = documents.take_text(info.id).unwrap().into_bytes();

        let utf16 = Charset::named("UTF-16LE", true).unwrap();
        let windows_1252 = Charset::named("windows-1252", false).unwrap();
        assert!(documents.convert(info.id, utf16).unwrap().converted);
        assert!(!documents.convert(info.id, windows_1252).unwrap().converted);
        assert!(documents.convert(info.id, utf16).unwrap().converted);
        assert_eq!(fs::read(&path).unwrap(), original);

        assert!(documents.save(info.id, &text, false).unwrap());
        let units = "caf\u{e9} \u{201c}x\u{201d}\r\n".encode_utf16().flat_map(u16::to_le_bytes);
        assert_eq!(fs::read(&path).unwrap(), [vec![0xFF, 0xFE], units.collect()].concat());

        documents.convert(info.id, windows_1252).unwrap();
        assert!(documents.save(info.id, &text, false).unwrap());
        assert_eq!(fs::read(&path).unwrap(), original);
    }

    #[test]
    fn a_character_that_does_not_fit_stops_the_save() {
        let original = b"caf\xE9\n";
        let (_dir, path) = file_with(original);
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        let error = documents.save(id, "caf\u{e9}\nz\u{142}\n".as_bytes(), false).unwrap_err();
        assert!(matches!(error, AppError::Unmappable { line: 2, column: 2, .. }), "{error}");
        assert_eq!(fs::read(&path).unwrap(), original);
    }

    #[test]
    fn reopening_with_another_encoding_reads_the_disk_again_and_keeps_the_bytes() {
        let original = b"caf\xE9\n";
        let (_dir, path) = file_with(original);
        let documents = documents();
        let id = open_in_editor(&documents, &path);

        let info = documents.reopen_as(id, Charset::named("windows-1251", false).unwrap()).unwrap();
        assert_eq!((info.id, info.encoding), (id, Some("windows-1251")));
        // The editor still shows the old reading. Saving that would change the file.
        assert!(matches!(documents.save(id, "caf\u{e9}\n".as_bytes(), false), Err(AppError::InvalidText)));
        let text = documents.take_text(id).unwrap();
        assert_eq!(text, "caf\u{439}\n");
        assert!(!documents.save(id, text.as_bytes(), false).unwrap());
        assert_eq!(fs::read(&path).unwrap(), original);

        // If the file is gone, the open document stays usable.
        fs::remove_file(&path).unwrap();
        assert!(documents.reopen_as(id, Charset::named("UTF-8", false).unwrap()).is_err());
        fs::write(&path, original).unwrap();
        assert!(documents.save(id, "ok\n".as_bytes(), false).unwrap());
    }

    #[test]
    fn a_new_file_gets_its_name_with_save_as_and_is_a_normal_file_after_that() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notes.md");
        let documents = documents();
        let info = documents.create_plain("Untitled");
        assert_eq!((info.name.as_str(), info.encoding, info.is_new), ("Untitled", Some("UTF-8"), true));
        assert!(matches!(documents.save(info.id, b"one\n", false), Err(AppError::Unnamed)));
        assert_eq!(documents.save_as_suggestion(info.id).unwrap(), (None, "Untitled.txt".into()));

        // The encoding can be chosen before there is a file.
        let info = documents.convert(info.id, Charset::named("UTF-8", true).unwrap()).unwrap();
        assert!(!info.converted);
        let bytes = documents.encode(info.id, b"one\n").unwrap();
        let info = documents.save_as(info.id, &path, &bytes).unwrap();
        assert_eq!((info.name.as_str(), info.converted, info.is_new), ("notes.md", false, false));
        assert_eq!(fs::read(&path).unwrap(), b"\xEF\xBB\xBFone\n");

        assert!(!documents.save(info.id, b"one\n", false).unwrap());
        assert!(documents.save(info.id, b"two\n", false).unwrap());
        assert_eq!(fs::read(&path).unwrap(), b"\xEF\xBB\xBFtwo\n");
    }

    #[test]
    fn a_new_file_is_written_as_the_settings_say() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new.txt");
        let documents = documents();
        let charset = Charset::named("UTF-16LE", true).unwrap();
        let info = documents.create("Untitled".into(), charset, LineEnding::Lf);
        assert_eq!(
            (info.encoding, info.bom, info.line_ending),
            (Some("UTF-16LE"), true, Some(LineEnding::Lf))
        );
        assert!(!info.converted);
        let bytes = documents.encode(info.id, b"a\n").unwrap();
        documents.save_as(info.id, &path, &bytes).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"\xFF\xFEa\0\n\0");
    }

    #[test]
    fn save_as_leaves_the_old_file_alone_and_can_replace_another() {
        let (dir, path) = file_with(b"old\n");
        let other = dir.path().join("other.txt");
        fs::write(&other, "something else").unwrap();
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        assert_eq!(
            documents.save_as_suggestion(id).unwrap(),
            (Some(dir.path().to_path_buf()), "file.txt".into())
        );
        documents.save_as(id, &other, b"new\n").unwrap();
        assert!(documents.save(id, b"newer\n", false).unwrap());
        assert_eq!(fs::read(&path).unwrap(), b"old\n");
        assert_eq!(fs::read(&other).unwrap(), b"newer\n");
    }

    #[test]
    fn save_as_is_the_way_out_when_the_file_was_changed_or_deleted() {
        let (_dir, path) = file_with(b"one\n");
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        fs::write(&path, "theirs\n").unwrap();
        assert!(matches!(documents.save(id, b"mine\n", false), Err(AppError::ChangedOnDisk { .. })));
        documents.save_as(id, &path, b"mine\n").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"mine\n");

        fs::remove_file(&path).unwrap();
        assert!(matches!(documents.save(id, b"two\n", false), Err(AppError::Missing { .. })));
        documents.save_as(id, &path, b"two\n").unwrap();
        assert!(!documents.save(id, b"two\n", false).unwrap());
    }

    #[test]
    fn a_failed_save_as_changes_nothing() {
        let (dir, path) = file_with(b"one\n");
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        let nowhere = dir.path().join("no-such-folder").join("file.txt");
        assert!(matches!(documents.save_as(id, &nowhere, b"two\n"), Err(AppError::Create { .. })));
        assert!(documents.save(id, b"three\n", false).unwrap());
        assert_eq!(fs::read(&path).unwrap(), b"three\n");
    }

    #[test]
    fn a_file_that_opened_read_only_cannot_be_saved_under_another_name() {
        // What the editor shows is not what is in the file, so the copy would be damaged.
        let (_dir, path) = file_with(b"\x00\x01\x02binary\xFF");
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        assert!(matches!(documents.encode(id, b"binary"), Err(AppError::ReadOnly { .. })));
    }

    /// Closes the app with `saved` as the state of a file, and starts it again.
    fn restart(saved: &SavedDocument, draft: Option<&str>) -> (Documents, Result<Restored, AppError>) {
        let saved = serde_json::from_slice(&serde_json::to_vec(saved).unwrap()).unwrap();
        let documents = documents();
        let id = documents.expect(saved).id;
        let restored = documents.load(id, draft.map_or(Unsaved::None, |text| Unsaved::Text(text.into())));
        (documents, restored)
    }

    #[test]
    fn unsaved_text_comes_back_with_its_file_and_encoding() {
        let (_dir, path) = file_with("caf\u{e9}\r\n".as_bytes());
        let before = documents();
        let info = before.open(&path).unwrap();
        let utf_16 = Charset::named("UTF-16LE", true).unwrap();
        before.convert(info.id, utf_16).unwrap();

        let (after, restored) = restart(&before.saved(info.id).unwrap(), Some("tea\r\n"));
        let Restored { info, has_file_text, problem } = restored.unwrap();
        assert!(has_file_text && problem.is_none() && info.converted);
        assert_eq!((info.encoding, info.bom), (Some("UTF-16LE"), true));
        // Nothing may be saved until the editor has both texts.
        assert!(matches!(after.save(info.id, b"x", false), Err(AppError::InvalidText)));
        assert_eq!(after.take_text(info.id).unwrap(), "caf\u{e9}\r\n");
        assert!(matches!(after.save(info.id, b"x", false), Err(AppError::InvalidText)));
        assert_eq!(after.take_draft(info.id).unwrap(), "tea\r\n");
        assert_eq!(fs::read(&path).unwrap(), "caf\u{e9}\r\n".as_bytes());
        assert!(after.save(info.id, b"a\r\n", false).unwrap());
        assert_eq!(fs::read(&path).unwrap(), b"\xFF\xFEa\0\r\0\n\0");
    }

    #[test]
    fn unsaved_text_never_overwrites_a_newer_file() {
        let (_dir, path) = file_with(b"old\n");
        let before = documents();
        let info = before.open(&path).unwrap();
        fs::write(&path, "newer\n").unwrap();

        let (after, restored) = restart(&before.saved(info.id).unwrap(), Some("mine\n"));
        let Restored { info, problem, .. } = restored.unwrap();
        assert!(problem.is_none() && changed(&after, info.id).is_some(), "{problem:?}");
        assert_eq!(after.take_text(info.id).unwrap(), "newer\n");
        assert_eq!(after.take_draft(info.id).unwrap(), "mine\n");
        assert!(matches!(after.save(info.id, b"mine\n", false), Err(AppError::ChangedOnDisk { .. })));
        assert_eq!(fs::read(&path).unwrap(), b"newer\n");
        // Undoing all changes leaves the text that is on disk, and that is no conflict.
        assert!(!after.save(info.id, b"newer\n", false).unwrap());
        assert!(after.save(info.id, b"mine\n", false).unwrap());
    }

    #[test]
    fn stopping_right_after_a_save_is_not_a_conflict() {
        let (_dir, path) = file_with(b"old\n");
        let before = documents();
        let info = before.open(&path).unwrap();
        let saved = before.saved(info.id).unwrap();
        before.take_text(info.id).unwrap();
        before.save(info.id, b"mine\n", false).unwrap();

        let (_after, restored) = restart(&saved, Some("mine\n"));
        assert!(restored.unwrap().problem.is_none());
    }

    #[test]
    fn unsaved_text_comes_back_even_if_the_file_cannot_be_read() {
        type Damage = fn(&Path);
        let damages: [(Damage, &str); 3] = [
            (|path| fs::remove_file(path).unwrap(), ""),
            (|path| fs::remove_file(path).and_then(|()| fs::create_dir(path)).unwrap(), ""),
            (|path| fs::write(path, b"\0\x01\x02\xFF").unwrap(), "this looks like a binary file"),
        ];
        for (damage, expected) in damages {
            let (dir, path) = file_with(b"old\n");
            let before = documents();
            let info = before.open(&path).unwrap();
            let saved = before.saved(info.id).unwrap();
            damage(&path);

            let (after, restored) = restart(&saved, Some("mine\n"));
            let Restored { info, has_file_text, problem } = restored.unwrap();
            let Some(AppError::DraftOnly { name, reason }) = problem else { panic!("{problem:?}") };
            assert!(name == "file.txt" && !reason.is_empty() && reason.contains(expected), "{reason}");
            assert!(!has_file_text && !info.is_new && info.folder.is_some());
            assert_eq!(after.take_draft(info.id).unwrap(), "mine\n");
            assert!(after.save(info.id, b"mine\n", false).is_err());

            let copy = dir.path().join("copy.txt");
            let bytes = after.encode(info.id, b"mine\n").unwrap();
            after.save_as(info.id, &copy, &bytes).unwrap();
            assert_eq!(fs::read(&copy).unwrap(), b"mine\n");
        }
    }

    #[test]
    fn a_file_without_unsaved_text_opens_as_it_is_now() {
        let (_dir, path) = file_with(b"\xE9\n");
        let before = documents();
        let id = before.open(&path).unwrap().id;
        // Not what is detected, so it has to be remembered.
        before.reopen_as(id, Charset::named("windows-1251", false).unwrap()).unwrap();
        let saved = before.saved(id).unwrap();

        let (after, restored) = restart(&saved, None);
        let restored = restored.unwrap();
        assert_eq!((restored.info.encoding, restored.has_file_text), (Some("windows-1251"), true));
        assert_eq!(after.take_text(restored.info.id).unwrap(), "\u{439}\n");

        fs::write(&path, "changed \u{439}\n").unwrap();
        let (after, restored) = restart(&saved, None);
        let restored = restored.unwrap();
        assert!(restored.info.encoding == Some("UTF-8") && restored.problem.is_none());
        assert!(after.take_text(restored.info.id).unwrap().starts_with("changed"));

        fs::remove_file(&path).unwrap();
        assert!(matches!(restart(&saved, None).1, Err(AppError::Open { .. })));
    }

    #[test]
    fn nothing_is_read_before_it_is_needed() {
        let (_dir, path) = file_with(b"old\n");
        let before = documents();
        let id = before.open(&path).unwrap().id;
        let saved = || serde_json::to_string(&before.saved(id).unwrap()).unwrap();
        let expected = saved();

        let after = documents();
        let info = after.expect(serde_json::from_str(&expected).unwrap());
        assert_eq!((info.name.as_str(), info.encoding, info.is_new), ("file.txt", Some("UTF-8"), false));
        // A crash now must not make a difference.
        assert_eq!(serde_json::to_string(&after.saved(info.id).unwrap()).unwrap(), expected);
        // The editor shows nothing yet, and that must never get into the file.
        assert!(matches!(after.save(info.id, b"", false), Err(AppError::InvalidText)));
        assert!(matches!(after.encode(info.id, b""), Err(AppError::InvalidText)));
        assert!(after.take_text(info.id).is_err());

        // It counts as open.
        assert_eq!(after.open(&path).unwrap().id, info.id);
        let new = after.create_plain("Untitled").id;
        assert!(matches!(after.save_as(new, &path, b"new\n"), Err(AppError::OpenElsewhere { .. })));

        // Also after closing it, which needs no text.
        after.close(info.id);
        assert!(matches!(after.load(info.id, Unsaved::None), Err(AppError::NotOpen)));
        let info = after.reopen_closed().unwrap().unwrap();
        assert_eq!(after.take_text(info.id).unwrap(), "old\n");
        assert!(after.load(info.id, Unsaved::None).is_err());
    }

    #[test]
    fn a_file_that_cannot_be_read_can_be_tried_again() {
        let (_dir, path) = file_with(b"old\n");
        let before = documents();
        let saved = before.saved(before.open(&path).unwrap().id).unwrap();
        fs::remove_file(&path).unwrap();
        let after = documents();
        let id = after.expect(saved).id;
        for _ in 0..2 {
            assert!(matches!(after.load(id, Unsaved::None), Err(AppError::Open { .. })));
        }
        fs::write(&path, "newer\n").unwrap();
        let restored = after.load(id, Unsaved::None).unwrap();
        assert!(restored.info.id == id && restored.problem.is_none());
        assert_eq!(after.take_text(id).unwrap(), "newer\n");
        assert!(after.save(id, b"mine\n", false).unwrap());
    }

    #[test]
    fn trying_again_with_unsaved_text_still_protects_a_newer_file() {
        for (back, is_newer) in [("old\n", false), ("newer\n", true)] {
            let (_dir, path) = file_with(b"old\n");
            let before = documents();
            let saved = before.saved(before.open(&path).unwrap().id).unwrap();
            fs::remove_file(&path).unwrap();
            let (after, restored) = restart(&saved, Some("mine\n"));
            let id = restored.unwrap().info.id;
            after.take_draft(id).unwrap();
            let again = after.load(id, Unsaved::InEditor).unwrap();
            assert!(matches!(again.problem, Some(AppError::DraftOnly { .. })) && !again.has_file_text);

            fs::write(&path, back).unwrap();
            let again = after.load(id, Unsaved::InEditor).unwrap();
            assert_eq!((again.problem.is_none(), changed(&after, id).is_some()), (true, is_newer));
            assert_eq!(after.take_text(id).unwrap(), back);
            assert_eq!(after.save(id, b"mine\n", false).is_ok(), !is_newer);
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_another_program_locks_can_be_tried_again() {
        use std::os::windows::fs::OpenOptionsExt;
        let (_dir, path) = file_with(b"old\n");
        let before = documents();
        let saved = before.saved(before.open(&path).unwrap().id).unwrap();
        let lock = fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
        let after = documents();
        let id = after.expect(saved).id;
        assert!(matches!(after.load(id, Unsaved::None), Err(AppError::Open { .. })));
        drop(lock);
        assert!(after.load(id, Unsaved::None).unwrap().has_file_text);
    }

    #[test]
    fn a_text_that_comes_with_the_app_opens_once_and_cannot_be_changed() {
        let documents = documents();
        let info = documents.open_built_in("Licenses", "one\ntwo\n");
        assert_eq!((info.is_new, info.folder), (false, None));
        assert_eq!(info.read_only.as_deref(), Some("it is part of Quillrack"));
        assert_eq!(documents.take_text(info.id).unwrap(), "one\ntwo\n");
        assert_eq!(documents.open_built_in("Licenses", "one\ntwo\n").id, info.id);

        let utf_8 = Charset::named("UTF-8", true).unwrap();
        assert!(matches!(documents.save(info.id, b"new", false), Err(AppError::ReadOnly { .. })));
        assert!(matches!(documents.encode(info.id, b"new"), Err(AppError::ReadOnly { .. })));
        assert!(matches!(documents.convert(info.id, utf_8), Err(AppError::ReadOnly { .. })));

        documents.close(info.id);
        assert!(documents.reopen_closed().unwrap().is_none());
    }

    #[test]
    fn a_folder_says_that_it_is_one() {
        let (dir, _) = file_with(b"text");
        assert!(matches!(documents().open(dir.path()), Err(AppError::Folder { .. })));
    }

    #[test]
    fn a_file_that_is_already_open_is_not_opened_twice() {
        let (dir, path) = file_with(b"one\n");
        let documents = documents();
        let id = open_in_editor(&documents, &path);
        let detour = dir.path().join("..").join(dir.path().file_name().unwrap()).join("file.txt");
        assert_eq!(documents.open(&detour).unwrap().id, id);
        // Still after a save, which puts another file in its place.
        documents.save(id, b"two\n", false).unwrap();
        assert_eq!(documents.open(&path).unwrap().id, id);
        #[cfg(windows)]
        assert_eq!(documents.open(&dir.path().join("FILE.TXT")).unwrap().id, id);

        documents.close(id);
        assert_ne!(documents.open(&path).unwrap().id, id);
    }

    #[test]
    fn save_as_refuses_a_file_that_another_tab_has_open() {
        let (dir, path) = file_with(b"one\n");
        let documents = documents();
        let first = open_in_editor(&documents, &path);
        let new = documents.create_plain("Untitled").id;
        assert!(matches!(documents.save_as(new, &path, b"new\n"), Err(AppError::OpenElsewhere { .. })));
        assert_eq!(fs::read(&path).unwrap(), b"one\n");

        // Also under the name it got with Save As, and if that file was deleted meanwhile.
        let copy = dir.path().join("copy.txt");
        documents.save_as(first, &copy, b"one\n").unwrap();
        fs::remove_file(&copy).unwrap();
        assert!(matches!(documents.save_as(new, &copy, b"new\n"), Err(AppError::OpenElsewhere { .. })));
        // Its old file is free again.
        documents.save_as(new, &path, b"new\n").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new\n");
    }

    #[test]
    fn closed_files_reopen_last_one_first() {
        let dir = tempfile::tempdir().unwrap();
        let paths = ["a", "b", "c"].map(|name| dir.path().join(name));
        let documents = documents();
        let ids = paths.each_ref().map(|path| {
            fs::write(path, "text").unwrap();
            documents.open(path).unwrap().id
        });
        ids.into_iter().for_each(|id| documents.close(id));
        documents.close(documents.create_plain("Untitled").id);
        documents.open(&paths[1]).unwrap();

        let reopened = || documents.reopen_closed().map(|info| info.map(|info| info.name));
        assert_eq!(reopened().unwrap().as_deref(), Some("c"));
        // "b" is open again already.
        fs::remove_file(&paths[0]).unwrap();
        assert!(matches!(reopened(), Err(AppError::Open { .. })));
        assert_eq!(reopened().unwrap(), None);
    }

    #[test]
    fn closed_and_unknown_documents_are_rejected() {
        let (_dir, path) = file_with(b"one\n");
        let documents = documents();
        let id = documents.open(&path).unwrap().id;
        documents.close(id);
        assert!(matches!(documents.save(id, b"two\n", false), Err(AppError::NotOpen)));
        assert!(matches!(documents.take_text(id), Err(AppError::NotOpen)));
    }
}
