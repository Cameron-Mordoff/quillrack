# 0007: One editor for all tabs, and the page decides about closing

Date: 2026-12-29
Status: accepted. Decision 0010 replaces "Closing" for quitting and for closing the window: they ask only if unsaved text cannot be kept.

## Tabs

There is one CodeMirror editor. Each tab keeps its own editor state: the text, undo history, selection and line endings, plus the scroll position. Changing tabs swaps that state.

- There is always at least one tab. Closing the last one leaves an empty new file, and closing that closes the window.
- An opened file takes the place of an empty new file.
- A file is open only once. Rust compares paths after resolving symlinks. Opening the file again goes to its tab, and Save As refuses a file that another tab has open, because the two would overwrite each other.
- Three tabs of 100 MB use about 1.2 GB on Windows, against 1.1 GB for one. So there is no warning about opening several large files.
- The page gets the folder of a file, but only to show it. Every command still uses the document's number.

## Closing

Only the page knows what is unsaved, so it asks: Save, Don't Save or Cancel, one tab at a time. Nothing is closed until every question is answered. One Cancel, a cancelled save dialog or a failed save keeps all tabs. Text typed after an answer is asked about again.

| What the user does | What happens |
|---|---|
| Close button, Alt+F4 | Rust holds the window open and runs the page's command |
| Exit, Quit, Close Window in the menu | Our own commands. The native menu items would not ask |
| Quit in the Dock, logging out (macOS) | Tauri has no event for these, so `shared/quit_macos.rs` adds the method that macOS calls first |

The page tells Rust when something is unsaved. If nothing is, Rust lets Windows close the window and macOS quit at once. So a page that stopped responding cannot block that, and logging out is not held up for nothing. If something is unsaved, macOS stops the logout, and the user starts it again after answering.

On macOS, closing the window hides it and the app keeps running. A click on the Dock icon or any menu command brings it back.

## Not covered

- **Shutting down Windows, a crash or a power cut** ends the app without asking. The next start brings the unsaved text back: see decision 0009.
- **A page that stops responding** kept the window open. Since decision 0010, Windows closes it after 5 seconds, or asks if something is not written down.
