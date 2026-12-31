# 0009: Unsaved text is kept in recovery files

Date: 2026-12-29
Status: accepted

## Decision

While you type, Quillrack writes unsaved text to a `session` folder in its private data folder. After a crash, a forced quit or a power cut, the next start brings back the tabs and their text. It never writes to your own files by itself.

| System | Folder |
|---|---|
| Windows | `%LOCALAPPDATA%\dev.quillrack.editor\session` |
| macOS | `~/Library/Application Support/dev.quillrack.editor/session`, or the same inside the app's container when sandboxed |

## When

- One second after the last key press, and every two seconds if you never stop.
- The whole text is written each time. So a large text waits longer for its next turn, or typing would keep the disk busy at 25 MB per second.
- The text goes to Rust in pieces of 256 KB between key presses, so typing does not wait for it.

Measured on the Windows PC (i7-12700K, NVMe) while typing without a pause:

| File | One write takes | Time between two writes | Typing, work per key (p95) | Slowest frame |
|---|---|---|---|---|
| 10 MB | 0.2 s | 4.4 s | 1.4 ms | 7 ms |
| 10 MB on one line | 0.2 s | 4.4 s | 2.6 ms | 11 ms |
| 50 MB | 1.1 s | 22 s | 1.8 ms | 8 ms |

## How it stays consistent

1. Each text goes to a new file, which is flushed to the disk.
2. Then a list of the tabs, `tabs.json`, is swapped in as one step. It names the text files and holds a checksum of each.
3. Then text files that are not in the list are deleted.

Only the list counts. Wherever the app is cut off, the list on disk fits the texts on disk.

A list or a text that is damaged, or that comes from a newer version, is moved to `session-damaged` beside it. Quillrack says so, never uses it, and never deletes it.

## What comes back

| What happened to the file meanwhile | What you see |
|---|---|
| Nothing | The tab with your text. One undo returns to the text on disk |
| It changed | The same, and the choice between both versions: see decision 0011 |
| It is gone, locked or not text any more | Your text, and a message. If the file is gone, saving can bring it back |
| It had no unsaved text | The file as it is now. If it cannot be read, an empty tab that says why: see decision 0010 |

Encodings, line endings and conversions that were not saved come back too. Undo steps from before the crash do not.

## When the files are deleted

- The text of a tab: when you save it, close it or undo every change.
- Not when you quit. The next start brings the text back: see decision 0010.
- Everything: when you quit while nothing can be written, and have answered the questions about unsaved changes.
- Nothing is deleted before the page knows what is there.

## Privacy

Unsaved text can hold passwords. The folder is readable only for your user account, plus administrators. **The files are not encrypted.** A setting to turn recovery off comes with the settings in Phase 2.

## If only the page crashes

The page runs in a process of its own, so it can crash while the app lives on. Quillrack then loads the page again, and the tabs come back as after a restart. If it crashes more than three times within a minute, Quillrack says so and closes, with the text kept. Otherwise a tab that makes the page crash would do so forever.

- **macOS:** Tauri has an event for this.
- **Windows:** Tauri has none, so Quillrack asks WebView2 through `webview2-com`, which Tauri uses as well. If all of WebView2 is gone, loading the page again cannot work, and Quillrack closes with the same message.

Without this, a window with unsaved text could not even be closed, because the page has to ask about it.

## Only one app at a time

Two apps would delete each other's files. On Windows, `tauri-plugin-single-instance` brings the open window to the front instead. On macOS the system does that. The plug-in cannot do it there, because it needs a file in `/tmp`, which the sandbox forbids.

A lock on the folder covers the rest, such as one user with two remote sessions. The second app then works without recovery, and says so.

## Not covered

- **The last one or two seconds of typing**, and more for very large files: see the table above.
- **Half of a surrogate pair**, a broken character that almost never occurs. It comes back as U+FFFD.
