# 0002: License policy for dependencies

Date: 2026-12-27
Status: accepted. Updated 2026-12-29 with what really ships, and with the installer.

## Decision

Quillrack may ship these licenses: MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, Zlib, 0BSD, CC0-1.0, Unlicense and Unicode-3.0.

MPL-2.0 is allowed only for the packages named here, and only unmodified:

| Package | Comes from | Ships in the app |
|---|---|---|
| `cssparser`, `cssparser-macros`, `selectors`, `dtoa-short` | Tauri (HTML handling) | No, only used by build-time macros |
| `option-ext` | Tauri (`dirs`) | Yes |
| `lightningcss` | Vite | No, build tool only |

The Windows installer is made with NSIS, which is under the zlib license. Its LZMA module is under the Common Public License 1.0, with an exception that lets installers use it under any license. We use both unmodified. The Microsoft Store package does not contain NSIS.

GPL, LGPL and AGPL stay out. Any other license, or another MPL package, needs a new decision.

## Why

Tauri 2 cannot be used without the MPL crates. MPL-2.0 is copyleft per file, not per program, so a closed-source app can include unmodified MPL files.

## What it requires

- Never patch or vendor a modified copy of these packages without revisiting this record.
- The app must show the license texts of everything that ships, including the MPL text, and say where to get the source. Help > Third-Party Licenses does that.
- `npm run notices` collects the texts. It covers the Rust packages, Rust's standard library, the npm packages that end up in the page, the WebView2 loader and the installer. CI fails if a text is missing or the file is out of date.
- CI enforces the list for both Rust and npm.
