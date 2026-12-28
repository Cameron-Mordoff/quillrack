# 0002: License policy for dependencies

Date: 2026-12-27
Status: accepted

## Decision

Quillrack may ship these licenses: MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, Zlib, 0BSD, CC0-1.0, Unlicense and Unicode-3.0.

MPL-2.0 is allowed only for the packages named here, and only unmodified:

| Package | Comes from | Ships in the app |
|---|---|---|
| `cssparser`, `cssparser-macros`, `selectors`, `dtoa-short` | Tauri (HTML handling) | Possibly |
| `option-ext` | Tauri (`dirs`) | Yes |
| `lightningcss` | Vite | No, build tool only |

GPL, LGPL and AGPL stay out. Any other license, or another MPL package, needs a new decision.

## Why

Tauri 2 cannot be used without the MPL crates. MPL-2.0 is copyleft per file, not per program, so a closed-source app can include unmodified MPL files.

## What it requires

- Never patch or vendor a modified copy of these packages without revisiting this record.
- The third-party notices in the About window must include the MPL text and say where to get the source.
- CI enforces the list for both Rust and npm.
