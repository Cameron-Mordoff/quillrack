# Quillrack

A fast, native-feeling text editor for Windows and macOS, built for IT engineers and homelabbers. It opens instantly, never damages a file, and has the everyday text tools built in.

It is also the proof of concept for selling small apps through the Mac App Store and Microsoft Store. Priorities, in order: a good editor, store-ready, reusable.

Full spec, architecture and roadmap: `docs/HANDOFF.md`. Read it before planning any phase. Decisions are recorded in `docs/decisions/`.

## Stack

- Shell: Tauri 2.x (Rust). Do not move to a Tauri 3 pre-release.
- Editor engine: CodeMirror 6
- UI: Svelte 5 + TypeScript (strict), Vite, plain CSS with custom properties
- Tests: `cargo test`, Vitest
- Package manager: npm

## Commands

Keep this list correct as scripts are added.

- `npm run tauri dev` - run the app
- `npm run tauri build` - build installers for the current OS
- `npm run tauri build -- --debug --no-bundle` - quick build for functional checks, never for performance
- `npm run build:preview` - the same app as "Quillrack Preview", with its own data, to try next to an installed Quillrack
- `npm run check` - Svelte and TypeScript checks
- `npm test` - frontend tests
- `cargo test --manifest-path src-tauri/Cargo.toml` - Rust tests
- `cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings` - Rust lint
- `npm run licenses` - npm license check
- `npm run notices` - writes the licenses of everything that ships; run it after any dependency or toolchain change, or CI fails
- `npm run icons` - app icon files from the SVGs in `src-tauri/icons`
- `npm run build:harness` - release build with the test harness, needed by the next three
- `npm run e2e` - open, edit and save every fixture in the real app, and test tabs, closing, session restore, changes by other programs, searching, settings, languages, editing, the command palette, recent files, dropped files and crash recovery
- `npm run bench:all` - all benchmarks; `npm run bench` runs one
- `npm run shortcuts` - guided test of shortcuts and the menu; you press the keys and click
- `npm run build:sandbox`, then `npm run mac:sandbox` - macOS sandbox check, on a Mac only

## Rules that must not be broken

1. **Never corrupt a file.** Opening and saving an unedited file must produce identical bytes. This covers encoding, BOM, line endings and the final newline.
2. **Never lose work.** Unsaved buffers survive a crash, a forced quit and a reboot.
3. **Saves are safe.** A failed save leaves the original file intact and tells the user.
4. **Rust owns the disk.** The frontend has no direct filesystem access. It calls narrow, typed Tauri commands.
5. **File contents are untrusted.** Never render them as HTML, never execute them, and never log them.
6. **No network traffic** except an update check the user can turn off (direct builds) and store purchases. No telemetry, accounts or cloud features.
7. **Keep it sellable.** Permissively licensed dependencies only. Notepad++ is GPL: take ideas from it, not source, icons or theme files.
8. **Stay sandbox-safe.** All file access goes through the Rust `FileAccess` interface and must work in the macOS App Sandbox. No private Apple APIs.

## How to work

- Work on one roadmap phase at a time. Plan first, get approval, then build.
- Use a branch per feature and small commits in Conventional Commits style. Do not push, merge or tag unless asked.
- Anything touching open, save, encoding or recovery needs tests in the same change.
- Before calling work done, run the checks, the tests and the linter, and report the real results.
- Say which OS you tested on. Never claim that something works on an OS you have not run it on.
- Ask before adding a dependency. Say what it does, its license, and why we should not write it ourselves.
- If a request falls under "Not building" in the handoff, point that out before starting.
- When a decision changes, add a short record to `docs/decisions/` and update the handoff.
- Explain Rust choices briefly. Cameron is a senior IT engineer, not a full-time Rust developer.

## Conventions

- Every user action is a named command in one registry. Menus, shortcuts and the command palette all read from it.
- Use Ctrl on Windows and Cmd on macOS through CodeMirror's `Mod` key. Never hard-code either.
- Text tools are pure functions, `(input: string, options) => Result`, with no UI or editor imports. Tools for lines take and return a list of lines, and cannot fail.
- Rust commands return `Result<T, AppError>` with a message a user can act on. No `unwrap()` outside tests.
- Code in `shared/` folders must not import anything specific to Quillrack. Do not generalize beyond what Quillrack needs today.
- Record repeatable setup, signing and release steps in `docs/playbook.md`.
- Record what would help with other apps in `docs/lessons.md`, in the same change that taught it. Quillrack is the first of several apps.
- Heavy dialogs and language packs load on demand, to protect startup time.
