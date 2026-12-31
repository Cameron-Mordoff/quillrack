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

The script makes a test file in a new folder in your home folder and asks you to pick it in the open dialog. It then checks that the app can save it, reopen it after a restart without a dialog, and leave it unchanged when a save fails. Near the end, Finder shows a second file, and you drag that onto the window. The app refuses any other file, and the folder is removed at the end.

CI runs the same check with `-- --auto`. An entitlement then grants that one file, because nobody is there to use the dialog. So CI does not prove that a file works that was picked in the dialog or dropped on the window. Only a run on a real Mac does.

## Which build to use

| Need | Command |
|---|---|
| Check that something works | `npm run tauri build -- --debug --no-bundle` |
| Measure performance | `npm run tauri build -- --no-bundle` |
| Make an installer | `npm run tauri build` |
| Try something new while you use the installed Quillrack | `npm run build:preview` |

The preview is called "Quillrack Preview". It has its own data folder and runs next to the installed app, so its tabs and settings cannot get mixed up with yours. It is in `src-tauri/target/release`, as `quillrack-preview.exe` on Windows and as `bundle/macos/Quillrack Preview.app` on macOS.

Never measure performance on a debug build.

## Make a release

1. On a branch, set the new version in `package.json` and in `src-tauri/Cargo.toml`. Then update both lock files and check that all of them agree:

   ```powershell
   npm install --package-lock-only
   cargo update --manifest-path src-tauri/Cargo.toml --package quillrack
   node scripts/check-version.mjs
   ```

2. Merge that into `main`, and wait until CI is green.
3. Tag the merge commit and push the tag:

   ```powershell
   git switch main; git pull
   git tag v0.1.0
   git push origin v0.1.0
   ```

4. The release workflow runs CI again on that commit, builds both apps, starts each one, and makes a **draft** release. Nobody else sees a draft.
5. Download both files from the draft with a browser, so that they get the same warnings as for everyone else. Install and try them, and edit the notes.
6. Publish the draft.

If something is wrong before step 6, delete the draft and the tag, fix it, and start again. After publishing, never move a tag. Make a new version instead.

- The text above the list of pull requests is in `.github/release-notes.md`. The list itself uses the titles of the pull requests.
- A pull request that changes the release workflow or its scripts also builds both apps, but makes no release.
- The Mac app has an ad-hoc signature. Without one, macOS says that a downloaded app is damaged, and offers no way to open it.

## Update the third-party licenses

Help > Third-Party Licenses shows `src-tauri/third-party-licenses.txt`. Write it again after every change to a dependency or to the Rust version, and commit it with that change:

```powershell
npm run notices
```

- `npm run notices -- --check` only compares. CI runs it, and fails if the file is out of date.
- "No license text" means that a package comes without one. Save a copy from its repository in `scripts/licenses` and add it to the list in `scripts/notices.mjs`.
- The script cannot see a new version of NSIS, which comes with the Tauri CLI. After updating the CLI, compare `scripts/licenses/nsis.txt` with `COPYING` in `%LOCALAPPDATA%\tauri\NSIS-*`.

## Try the Microsoft Store package

It needs the Windows SDK. Build and pack the app:

```powershell
npm run tauri build -- --no-bundle
./scripts/pack-msix.ps1
```

Install it from PowerShell as administrator, and remove it again when you are done:

```powershell
Add-AppxPackage -Path src-tauri/target/release/msix/quillrack.msix -AllowUnsigned
Get-AppxPackage Quillrack.Trial* | Remove-AppxPackage
```

- An unsigned package needs no certificate and no Developer Mode. Windows only accepts it with a fixed number in the publisher, which the script adds.
- To run a command the way the packaged app would, use `Invoke-CommandInDesktopPackage`. It sees the same redirected `AppData` as the app.
- When testing, put files directly in `AppData\Roaming` too. In a folder of your own inside it, everything works, and the problem in decision 0008 stays hidden.

## Automated UI tests and benchmarks

These run inside a special build of the app, called `quillrack-harness`:

```powershell
npm run build:harness
npm run e2e
npm run bench -- startup
npm run bench -- typing json-10mb.json
npm run bench -- session json-10mb.json --tabs=20
npm run bench -- reload json-10mb.json
npm run bench -- search json-10mb.json --plain
npm run bench:all
npm run shortcuts
```

- `npm run e2e` opens, edits, undoes and saves every file in `test-fixtures/`, then compares the bytes on disk. It also goes through tabs, the questions about unsaved changes, and closing. Then it quits and starts the app several times, and checks that everything comes back. It changes and deletes files that are open. It finds and replaces text, and runs a pattern that never ends while it goes on typing. It changes the settings, in the file and in the window, and breaks the file. It checks which language files and new texts get, and loads every language once. It wraps, zooms, folds and indents text, and changes it with several cursors. It runs commands from the palette, opens recent files, and drops files on the window, for which the window has to stay in front. Last, it kills the app while typing, and only its page, and checks that the text comes back. On a Mac, the test that kills the page runs in CI only. `node scripts/e2e-recovery.mjs 30` does that 30 times. For these tests only, `HARNESS_PROFILE=debug` with `npm run build:harness -- --debug` is much quicker to build.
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
