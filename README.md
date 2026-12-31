<div align="center">

<img src="src-tauri/icons/icon.svg" alt="Quillrack icon" width="112">

# Quillrack

**A fast text editor for Windows and macOS, built for IT engineers and homelabbers.**

[![CI](https://github.com/Cameron-Mordoff/quillrack/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Cameron-Mordoff/quillrack/actions/workflows/ci.yml)
![Status: early development](https://img.shields.io/badge/status-early_development-f2b84b)
![Platforms: Windows 11 and macOS 15 or later](https://img.shields.io/badge/platform-Windows_11_%7C_macOS_15+-24425f)
![License: all rights reserved](https://img.shields.io/badge/license-all_rights_reserved-6e7781)

[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app)
[![Rust 1.101](https://img.shields.io/badge/Rust-1.101-B7410E?logo=rust&logoColor=white)](https://www.rust-lang.org)
[![Svelte 5](https://img.shields.io/badge/Svelte-5-FF3E00?logo=svelte&logoColor=white)](https://svelte.dev)
[![TypeScript 6](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![CodeMirror 6](https://img.shields.io/badge/CodeMirror-6-D30707)](https://codemirror.net)

[Features](#features) · [Performance](#performance) · [Getting started](#getting-started) · [Architecture](#architecture) · [Roadmap](#roadmap) · [Documentation](#documentation)

</div>

---

Quillrack sits between Notepad and VS Code. It's for the loose files that IT work is full of: a PowerShell script, a JSON policy export, a Docker Compose file, a 50 MB log. It aims to open instantly, leave every byte you didn't touch alone, and have the everyday text tools built in.

![Quillrack with four open files, showing a Conditional Access policy in JSON](docs/images/screenshot.png)

> [!IMPORTANT]
> Quillrack is in early development. Pre-releases are for testing. In version 0.1.0, a crash still loses unsaved text.

## Features

### Working today

- **Exact saves.** Opening and saving a file you didn't change leaves every byte as it was, including the BOM, line endings and final newline.
- **Nothing is overwritten by surprise.** If another program changes an open file, the tab shows the new version, and undo brings the old text back. With unsaved changes, you choose which version to keep, and until then Quillrack refuses to save. If a save fails, the original stays as it was.
- **Deleted files keep their text.** The tab stays, and saving can bring the file back.
- **Saves that respect the file.** Permissions, ACLs, hard links, symlinks, extended attributes and alternate data streams all survive. The exception is hard links on some network shares, because the server does not report them.
- **UTF-8, UTF-16 and older encodings.** Files in encodings such as Windows-1252 are detected and saved back the same way. You can reopen a file with another encoding, or convert it.
- **Line endings stay as they are.** LF, CRLF and CR all work, and in a file that mixes them every line keeps its own. Converting them is your choice, and you can undo it.
- **Read-only when unsure.** A file it can't save safely, such as a binary file or one with invalid characters, opens read-only and says why.
- **Command palette.** Press Ctrl+Shift+P (Cmd+Shift+P on a Mac) and type a few letters of what you want to do. What you used last comes first.
- **Native menus and shortcuts.** Every command is in the menu bar of your system. The status bar shows the cursor position, indentation, encoding, line endings and language, and lets you change all but the first.
- **Tabs.** Open several files at once, drag tabs into order and reopen one you closed. Each tab keeps its own undo history and scroll position.
- **Recent files, and drag and drop.** Open one of your last 15 files from the File menu or the palette, or drop files on the window. You can clear the list at any time.
- **Continue where you left off.** Quitting asks nothing. The next start brings back your tabs, unsaved text, cursor and window. Closing a tab still asks about unsaved changes.
- **Pinned tabs.** They stay on the left, and cannot be closed by accident.
- **Unsaved text survives a crash.** Quillrack keeps a copy while you type, and brings it back after a crash, a forced quit or a power cut. At most the last two seconds of typing are lost. In very large files it can be more: about 4 seconds at 10 MB and 20 seconds at 50 MB.
- **Find and replace.** With regex, capture groups, whole words, a live match count and an "only in the selection" option. One undo brings back everything that was replaced. A pattern that would run forever is stopped, and you can type meanwhile.
- **143 languages with colors.** Quillrack recognizes PowerShell, YAML, JSON, XML, shell scripts and many more, by their name or by what you paste. If it isn't sure, the text stays plain. You can always pick the language yourself.
- **Indentation that follows the file.** Quillrack sees if a file uses tabs or two, four or eight spaces, and does the same. New lines start where they belong, also in YAML and PowerShell.
- **Several cursors.** Add one with Ctrl+click, or select every place with the same text and change all of them at once.
- **Line tools.** Sort lines, also by number, remove duplicates and empty lines, trim, join, change case, and convert tabs to spaces and back. They work on the selection or the whole file.
- **Folding, word wrap, zoom and matching brackets.** Blocks, INI sections and `#region` can be folded. Whitespace can be shown, including the special spaces from websites that break a script.
- **Settings you can read.** Themes, font, tabs or spaces, word wrap, shortcuts and more, in a window or in one JSON file. A mistake in the file is reported with its line and never stops the app. See [all settings](docs/settings.md).
- **Large files.** Tested with files up to 100 MB.

### Planned for 1.0

| Area | What's coming |
|---|---|
| **Files** | Opening files from the command line |
| **Editing** | Column selection and bookmarks |
| **Search** | Find in folder |
| **Languages** | Colors for Bicep, Terraform, KQL, Batch and logs |
| **IT toolkit** | JSON, XML and YAML validation, Base64, JWT decode, hashes, compare, live log view, CSV columns |

### Private by design

No telemetry, no accounts and no cloud features. Your files stay on your computer.

The copies of unsaved text are readable only for your user account, and are deleted when you save or discard the text. They are not encrypted. You can turn them off in the settings.

The list of recent files stays on your computer too. **File > Open Recent > Clear Recent Files** empties it.

## Performance

Measured on release builds. The [full results](docs/measurements/phase-0.md) include the method and its limits.

| | Target | Windows 11, i7-12700K | macOS 27, M4 |
|---|---|---|---|
| Cold start after a restart | under 1 s | **0.47 s** | **0.74 s** |
| Open a 10 MB file | under 1 s | **0.14 s** | **0.04 s** |
| Open a 100 MB file | | **1.50 s** | **0.26 s** |
| Typing in a 10 MB file (p95) | under 16 ms | **1.4 ms** | **4 ms** |
| Windows installer | under 20 MB | **2 MB** | |

Typing is measured with highlighting off, which is the default for files above 2 MB.

## Getting started

Pre-releases are on the [releases page](https://github.com/Cameron-Mordoff/quillrack/releases), with a Windows installer and a Mac app for Apple Silicon and Intel. They are not signed yet, so both systems warn on the first start. The release notes say how to get past that.

### Build it yourself

**You need:** Node.js 24 or later, [Rust](https://rustup.rs), and the C++ Build Tools on Windows or the Xcode Command Line Tools on macOS. The [playbook](docs/playbook.md) has the full setup for both systems.

```bash
git clone https://github.com/Cameron-Mordoff/quillrack.git
cd quillrack
npm install
npm run tauri dev
```

### Useful commands

| Command | What it does |
|---|---|
| `npm run tauri dev` | Runs the app |
| `npm run tauri build` | Builds an installer for the current system |
| `npm run check` | Checks Svelte and TypeScript |
| `npm test` | Runs the frontend tests |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Runs the Rust tests |
| `npm run build:harness`, then `npm run e2e` | Opens, edits and saves every test file in the real app |

## Architecture

```mermaid
flowchart LR
    UI["Interface<br/>Svelte 5"] --- Editor["Editor<br/>CodeMirror 6"]
    UI -->|typed commands| Core["File handling<br/>Rust"]
    Core --> Access["FileAccess"]
    Access --> Win["Windows"]
    Access --> Mac["macOS App Sandbox"]
```

The interface runs in the system's own web view through [Tauri](https://tauri.app), which keeps the installer small. It never touches the disk itself. Rust does all reading and saving, and the interface refers to each open file only by a number.

| Folder | Contents |
|---|---|
| [`src/`](src) | Interface and editor |
| [`src-tauri/src/`](src-tauri/src) | Rust: opening, saving and file access |
| [`test-fixtures/`](test-fixtures) | Files with unusual encodings and line endings |
| [`scripts/`](scripts) | Benchmarks, app tests and license checks |
| [`docs/`](docs) | Plans, decisions and measurements |

## Roadmap

- [x] **Phase 0: Prove the stack.** Speed, safe saves and the macOS sandbox
- [x] **Phase 1: Trustworthy files.** Encodings, line endings, tabs and native menus
- [ ] **Phase 2: Daily driver.** Session restore, find and replace, themes and settings
- [ ] **Phase 3: Power editing.** Line tools, column mode, bookmarks and find in folder
- [ ] **Phase 4: IT toolkit.** Built-in tools, compare, log mode and CSV view
- [ ] **Phase 5: Release.** Mac App Store and Microsoft Store

## Documentation

| Document | What's in it |
|---|---|
| [Project handoff](docs/HANDOFF.md) | Full specification, known traps and roadmap |
| [Settings](docs/settings.md) | All settings, and how to change shortcuts |
| [Playbook](docs/playbook.md) | Setup, builds, tests and mistakes to avoid |
| [Lessons](docs/lessons.md) | What later apps can learn from this one |
| [Decisions](docs/decisions) | Why the project is built the way it is |
| [Measurements](docs/measurements) | Speed results and the macOS sandbox report |

## License

Copyright © 2026 Cameron Mordoff. All rights reserved.

This is not open source software. Third-party components keep their own licenses, under the [dependency license policy](docs/decisions/0002-license-policy.md). The app lists them under **Help > Third-Party Licenses**.
