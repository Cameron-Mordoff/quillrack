# Playbook

Repeatable steps for building and releasing Quillrack, and later apps.

## Set up a Windows machine

1. Install Node 24 LTS or later, and Git.
2. Install the Microsoft C++ Build Tools with the "Desktop development with C++" workload. The 2019 edition (16.11) with SDK 10.0.19041 works.
3. Install Rust:

   ```powershell
   winget install --id Rustlang.Rustup -e
   ```

4. Open a new terminal, then run this in the repo:

   ```powershell
   npm install
   npm run tauri dev
   ```

`rust-toolchain.toml` pins the Rust version. rustup downloads it on first use.

## Set up a Mac

Needs macOS 15 or later. Full Xcode is not needed for local builds.

```bash
xcode-select --install
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

Install Node 24 LTS or later from nodejs.org, open a new terminal, then run `npm install` in the repo.

## Check the macOS sandbox

Run this after any change to how files are opened, saved or remembered, and on each new macOS version:

```bash
npm run build:sandbox
npm run mac:sandbox
```

The script makes a test file in a new folder in your home folder and asks you to pick it in the open dialog. It then checks that the app can save it, reopen it after a restart without a dialog, and leave it unchanged when a save fails. The app refuses any other file, and the folder is removed at the end.

CI runs the same check with `-- --auto`. An entitlement then grants that one file, because nobody is there to use the dialog. So CI does not prove that a file picked in the dialog works. Only a run on a real Mac does.

## Which build to use

| Need | Command |
|---|---|
| Check that something works | `npm run tauri build -- --debug --no-bundle` |
| Measure performance | `npm run tauri build -- --no-bundle` |
| Make an installer | `npm run tauri build` |

Never measure performance on a debug build.

## Automated UI tests and benchmarks

These run inside a special build of the app, called `quillrack-harness`:

```powershell
npm run build:harness
npm run e2e
npm run bench -- startup
npm run bench -- typing json-10mb.json
npm run bench:all
npm run shortcuts
```

- `npm run e2e` opens, edits, undoes and saves every file in `test-fixtures/`, then compares the bytes on disk. It also goes through tabs, the questions about unsaved changes, and closing. For this test only, `HARNESS_PROFILE=debug` with `npm run build:harness -- --debug` is much quicker to build.
- Run `node scripts/gen-bench-files.mjs` once before the first benchmark. The options are listed in `scripts/bench.mjs`.
- `npm run bench:all` runs every benchmark in `docs/measurements/` and writes `bench-data/results.txt`.
- `npm run shortcuts` asks you to press each shortcut and use the menu, and checks that every command runs exactly once. It replaces what is on the clipboard. `npm run shortcuts -- tab app` asks only for commands whose ID starts with those words.
- Benchmark one scenario at a time, with nothing else running and the window visible. Hidden windows are not drawn, so the timings would be wrong.
- Never automate the real open dialog, because a mistake there can edit your own files. The harness build takes file names from a new temp folder instead, and refuses anything outside it.
- Never ship a build made with the `harness` feature.

## Mistakes to avoid

- **Content security policy and CodeMirror.** CodeMirror adds its own style tag at run time, which a strict policy blocks. Tauri puts a nonce on the inline style tag in `index.html`, and `src/lib/editor/setup.ts` passes that nonce to CodeMirror. Do not add `'unsafe-inline'`, and do not remove that tag.
- **TypeScript 7.** `svelte-check` supports it only experimentally and needs an extra package, so the project uses TypeScript 6.
- **Git line endings.** `test-fixtures/` is marked `-text`. Without that, Git rewrites the fixtures on Windows.
- **Saved scripts in the sandbox.** macOS adds a quarantine mark (`0082`) to every file that a sandboxed app saves. A saved shell script still runs from the terminal, so leave out the `files.user-selected.executable` entitlement. It avoids the mark, but a developer [reported an App Store rejection](https://developer.apple.com/forums/thread/115610) for it.
- **Lower case drive letter on Windows.** Vitest fails with `Cannot read properties of undefined (reading 'config')` if the terminal's folder starts with `c:\` instead of `C:\`. Run `cd C:\src\quillrack` first.
- **File tests on a network share.** Every Rust file test uses the temp folder, so point that at the share and run the tests from PowerShell. Use an empty test folder.

  ```powershell
  $env:TMP = '\\server\share\quillrack-test'; cargo test --manifest-path src-tauri/Cargo.toml; $env:TMP = $env:TEMP
  ```

  On a Samba NAS, 40 of 44 tests passed on 2026-12-29, and none of the other four is a fault in Quillrack. The NAS does not report hard links, it ignores the two "deny" permissions that the tests set, and it words the permissions of the private temporary file differently.

- **Browser shortcuts.** WebView2 reloads the page on F5 and Ctrl+R by default, which would lose unsaved text. `browserAcceleratorKeys` is off in `tauri.conf.json` to prevent that.
- **App icons.** Edit the SVGs in `src-tauri/icons`, then run `npm run icons`. It uses a simpler drawing for 16 to 32 px and Apple's margins for macOS. `npm run tauri icon` alone would do neither, and it adds iOS, Android and Microsoft Store images.
