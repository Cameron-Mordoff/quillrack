# Quillrack: project handoff

Status: Phase 1 finished December 29, 2026, with pre-release 0.1.0. Phase 2 is built and in its trial week, and Phase 3 is in progress (`docs/decisions/0017-phase-3-order.md`). Prepared December 27, 2026.
Place this file at `docs/HANDOFF.md`. `CLAUDE.md` goes in the repo root.

## 1. What this is

Quillrack is a text editor for Windows and macOS. It sits between Notepad and VS Code: more capable than the first, much lighter than the second.

**User:** Cameron, a senior IT engineer (Microsoft 365, Intune, Entra ID, Azure) and homelabber (unRAID, Proxmox, Home Assistant). Typical files are PowerShell, JSON, YAML, XML, CSV, Bicep, Terraform, Docker Compose, shell scripts, config files and logs.

**Bigger goals:** Quillrack is also the proof of concept for selling small personal apps, and the first source of reusable parts for later ones. The target is the Mac App Store and the Microsoft Store.

**Priority when these goals conflict:** a good editor first, store-ready second, reusable third.

**The test for any feature:** would an IT engineer use it weekly on a loose file, without opening a project? If not, leave it out.

## 2. What we take from other editors

| Editor | Worth taking |
|---|---|
| Notepad++ | Unsaved tabs that survive restart, column editing, macros, encoding and line-ending control, line operations, find in files |
| Sublime Text | Speed, multiple cursors, command palette, jump to anything |
| VS Code | Familiar shortcuts, side-by-side diff, clean settings |
| BBEdit / CotEditor | Mac-native behavior, serious text transformation |

## 3. Features

### Core (version 1.0)

**Files**
- Tabs: reorder, pin, reopen closed
- Session restore, including unsaved and untitled buffers
- Encodings: UTF-8 with or without BOM, UTF-16 LE/BE, Windows-1252 and other common legacy encodings
- "Reopen with encoding" and "Convert to encoding" as separate actions
- Line endings: detect LF, CRLF and mixed; convert on request
- Detect changes made on disk, then offer reload, keep or compare
- Recent files, drag and drop, file associations, single running instance
- Command line: `quillrack file.txt:120` opens at line 120

**Editing**
- Multiple cursors, column selection, folding, bracket matching, auto-indent
- Bookmarks, go to line, show whitespace, word wrap, zoom
- Line operations: sort, deduplicate, trim, join, move, duplicate, change case

**Search**
- Find and replace with regex, live match count and capture groups
- Find in folder with include/exclude globs and streaming results

**Languages**
- Automatic detection (section 6), always visible in the status bar and one click to override
- Highlighting for all common languages

**Interface**
- Command palette for every action
- Light, dark and follow-system themes
- Settings screen backed by a readable JSON file; editable shortcuts
- Printing

### Built-in tools (the reason to choose this editor)

All run locally on the selection, or on the whole file if nothing is selected. Each is a single undo step.

- JSON, XML and YAML: validate with line numbers; format and minify where that is safe
- Encode and decode: Base64 (including UTF-16LE, for PowerShell `-EncodedCommand`), URL, HTML entities, hex
- JWT decode, clearly labeled "signature not verified"
- Hashes: SHA-256, SHA-512, SHA-1 and MD5, of a selection or a file
- Generate GUIDs; convert Unix and Windows FILETIME timestamps
- Compare two tabs, a tab with disk, or a tab with the clipboard
- Log mode: follow a growing file (tail), highlight severity, filter to matching lines
- CSV: align columns for viewing without changing the file
- List conversion: lines to comma-separated, quoted, PowerShell array or JSON array
- Hidden character finder: non-breaking spaces, zero-width characters, smart quotes

### Later, if still wanted

- Split view, including two views of one file
- Macros: record, replay, save, run N times or to end of file
- Replace in a folder, with a preview
- Save with administrator rights (for example, the hosts file). Direct-download builds only: the Mac App Store forbids requesting root
- Open files over SFTP
- Read-only hex view
- Snippets
- Extra themes and user-defined languages
- iPad version (section 10)
- Linux build

### Not building

Language servers, debugger, built-in terminal, Git client, project system, plugin marketplace, AI features, cloud sync, accounts, telemetry, rich text.

VS Code already does these well, and they are how small editors become slow ones. Changing this list requires a decision record.

## 4. Architecture

| Layer | Choice | Reason |
|---|---|---|
| Shell | Tauri 2 | One codebase, small installers, uses the system webview |
| Backend | Rust | Safe, fast file handling and search |
| Editor | CodeMirror 6 | Modular, MIT licensed, handles large documents |
| UI | Svelte 5 + TypeScript | Small runtime, little boilerplate |

**Alternatives considered**
- *Electron + Monaco:* the most predictable rendering, but it ships a browser and amounts to rebuilding VS Code. If Phase 0 rules out Tauri, use Electron with CodeMirror instead, which keeps the frontend.
- *Qt + Scintilla:* closest to Notepad++ and the strongest on huge files, but means C++ and slower iteration.
- *Two native apps:* best feel, double the work.

**Main trade-off:** Tauri uses WebView2 (Chromium) on Windows and WKWebView (Safari's engine) on macOS. Rendering, clipboard, input methods and shortcuts can differ, so both must be tested throughout. Cameron has a Mac for development and testing. CI also builds on both systems.

Phase 0 tested this choice. See `docs/decisions/0001-stack.md`.

**Versions checked December 27, 2026:** Tauri 2.13.1, CodeMirror state 6.7.6, Svelte 5.63.0, Vite 8.4.6, TypeScript 7.1.2 (the project uses 6.x, see `docs/playbook.md`), Vitest 5.1.2. A Tauri 3 alpha exists; do not use it. Commit both lockfiles.

### Suggested layout

```
quillrack/
  CLAUDE.md
  docs/HANDOFF.md
  docs/decisions/
  src/
    lib/commands/     every command, and the menu
    lib/editor/       CodeMirror setup and extensions
    lib/languages/    detection, custom grammars
    lib/search/       find and replace, and the worker that does the searching
    lib/tools/        pure text tools
    lib/settings/     what can be set, and reading and changing the file
    lib/state/        tabs, session, changes on disk
    shared/           candidates for reuse (section 11), such as the command registry
    components/       tabs, status bar, palette, dialogs
  src-tauri/src/
    files/            open, save, encoding, line endings, changes on disk
    session/          recovery store
    search/           find in files
    shared/           Rust side of the same, including FileAccess
  test-fixtures/      odd encodings, mixed endings, malformed files
```

## 5. Known traps

Handle these in the design. They are expensive to add later.

1. **CodeMirror normalizes line endings.** A document containing `a\r\nb\nc` comes back with `\n` everywhere. It also treats a lone `\r` as a line break. The editor therefore tracks the ending of every line, and Rust writes the text exactly as it receives it: see `docs/decisions/0005-line-endings.md`. Never change endings silently.
2. **`encoding_rs` decodes UTF-16 but does not encode to it.** Write UTF-16 output ourselves, with tests.
3. **Encoding detection is a guess.** Check for a BOM, then strict UTF-8, then use a detector. If decoding was lossy, warn and block a normal save. If a character cannot be written in the target encoding, stop and show where it is.
4. **Temp-file-and-rename saves have side effects.** They can break symlinks and drop permissions, ACLs, extended attributes or alternate data streams. Preserve these, or fall back to an in-place write with a backup. On Windows, always give `ReplaceFileW` a backup name: without one, a failure can remove the original. Apple's replacement API keeps permissions, ACLs and extended attributes (tested on macOS 26 and 27), but refuses a file whose ACL denies deletion. Replacing a file also breaks its hard links, and a temp file beside a restricted file briefly has the folder's permissions, not the file's. `docs/decisions/0006-saving.md` says how saving handles all of this. Test network shares and cloud-synced folders.
5. **Files change while open.** Check the file again immediately before saving, not only every two seconds. See `docs/decisions/0011-changes-on-disk.md`.
6. **Recovery data is sensitive.** Unsaved tabs may hold passwords or tokens. Store them in the per-user app data folder with user-only permissions, delete them when a tab is discarded, and offer a setting to turn recovery off. Document that they are not encrypted. `docs/decisions/0009-recovery.md` says how it works, and `0013-settings.md` what happens when it is turned off.
7. **Large files.** Highlighting is the slow part, not the file size. The first limit comes from `docs/measurements/phase-0.md`; the one for the read-only viewer still needs measuring:
   - Up to 2 MB: everything on
   - 2 to 20 MB: highlighting off by default, with one click to turn it on. Picking the language in the status bar does that: see `docs/decisions/0014-languages.md`
   - 20 to 100 MB: the same. Wrapping and folding single blocks stay fast, and only Fold All has a limit: see `docs/decisions/0015-editing.md`
   - Over 100 MB: read-only viewer that reads chunks through Rust
   - Very long lines can be slower than large files, so size alone is not a safe limit
8. **Two regex engines.** The editor uses JavaScript regex. Rust's `regex` crate has no lookaround or backreferences. Choose an approach for folder search that supports both, and test that shared patterns match identically.
9. **Runaway regex.** A bad pattern can freeze the window. So every search runs in a worker that can be stopped: see `docs/decisions/0012-find-and-replace.md`.
10. **YAML formatting can destroy comments.** Ship validation first. Add formatting only if comments, anchors and quoting survive.
11. **JSON numbers.** `JSON.parse` corrupts integers above 2^53. Format by token instead of parsing and re-serializing.
12. **The Mac App Store sandbox limits file access.** See section 9. It affects saving, session restore, folder search and the command line, so build for it from the start.
13. **Close behavior.** On macOS, closing the last window does not normally quit the app, and Cmd+Q must still save the session. Tauri has no event for Quit in the Dock or for logging out: see `docs/decisions/0007-tabs-and-closing.md` and `0010-session.md`.
14. **Windows gives packaged apps a private copy of some `AppData` folders.** In the Microsoft Store version, a file that is saved directly in a folder such as `AppData\Roaming` disappears for every other program. Solve this before the Store release: see `docs/decisions/0008-msix.md`.

## 6. Language detection

Use the first confident answer:

1. The user's choice for this tab
2. User-defined file associations
3. Exact file name (`Dockerfile`, `docker-compose.yml`, `.gitconfig`)
4. Extension
5. Shebang or editor modeline
6. Content scoring, for untitled and unknown files

Content scoring reads only the first 64 KB. It runs on paste into an empty tab and stops once the user picks a language. Below the confidence threshold, stay on plain text: a wrong guess is worse than none.

All of this works since Phase 2, apart from the user's own file associations. `docs/decisions/0014-languages.md` says how, and how often it is right.

`@codemirror/language-data` 6.5.2 lists 143 languages, including PowerShell, YAML, JSON, XML, Dockerfile, Nginx, TOML, Shell and SQL. **It has no Batch, Terraform/HCL, Bicep, KQL or log support.** Those need community packages or small custom grammars. Check the license of any package first.

## 7. Performance targets

Measure on release builds and record the hardware. These are goals. The results are in `docs/measurements/phase-0.md`.

| Measure | Target |
|---|---|
| Cold start to typing | under 1 second |
| Open a 10 MB file | under 1 second |
| Typing latency, 10 MB file | under 16 ms per keystroke |
| Installer size | under 20 MB |

## 8. Security

- Strict content security policy with no remote content
- Minimal Tauri capabilities; no broad filesystem or shell permissions
- Validate every path and argument in Rust
- `cargo deny` (advisories and licenses) and `npm audit` in CI
- Signed updates in direct-download builds, with the update key kept out of the repo

## 9. Selling it: stores and sandbox

Rules checked December 27, 2026. Recheck them before Phase 5.

### What the Mac App Store requires

| Rule | Effect on Quillrack |
|---|---|
| App must be sandboxed | Reads and writes only files and folders the user has chosen |
| Updates only through the store | The built-in updater is compiled out of store builds |
| No root access | No administrator save in store builds |
| No added code after review | No downloadable plugins or grammars that contain code |
| No license keys | Paid unlocks use Apple's in-app purchase |
| Public APIs only | Do not enable Tauri's `macos-private-api` or `devtools` features in release builds |
| More than a repackaged website | Native menus, dialogs, shortcuts and file handling matter |

### Design for the sandbox now

- **Session restore and recent files:** a saved path is not enough after a restart. Store security-scoped bookmarks on macOS.
- **Safe saves:** permission to one file does not include its folder, so a temp file beside it can fail. Use Apple's file-replacement API on macOS.
- **Folder search:** only works in folders the user has picked.
- **Command line:** a path passed as an argument grants no access. Open files through the system (`open -a`) in store builds.
- **Network entitlement:** the sandboxed window stays blank without `com.apple.security.network.client`, even for local content. So the "no network" promise rests on the content security policy and on having no network code.
- **Bookmarks:** Tauri 2 has no support for security-scoped bookmarks, so `FileAccess` has its own. They survive restarts and replaced files. A file that is locked when its tab is shown does not open. The tab then says why and offers to try again.
- Put all of this behind one Rust interface, `FileAccess`, with sandboxed and unrestricted versions.

### Builds

One codebase, with a build flag for each channel:

| Channel | Updates | Payment |
|---|---|---|
| Mac App Store | Store | Apple in-app purchase |
| Microsoft Store (MSIX) | Store | Microsoft or our own |
| Direct download, optional | Built-in updater | To be decided |

### Costs

- **Apple:** $99 per year. Not needed until Phase 5. The Small Business Program reduces Apple's commission to 15%; it requires enrollment.
- **Microsoft:** registration is free for individuals, and the store signs MSIX packages at no charge. Tauri does not build MSIX, so `scripts/pack-msix.ps1` does. EXE and MSI submissions need our own certificate. Its commission on apps was reported as 15%.
- **Break-even:** at $9.99 with a 15% commission, about 12 Mac sales a year cover Apple's fee, before tax.

### Pricing

Undecided. Starting suggestion: free core editor with a one-time unlock for the IT toolkit. No subscription, since nothing here has a running cost. Do not build payment code before Phase 5, but keep every tool behind the command registry so a gate can be added in one place.

### Protect the right to sell

- Permissive licenses only (MIT, Apache-2.0, BSD, ISC, Zlib and similar). MPL is limited to the packages named in `docs/decisions/0002-license-policy.md`; GPL, LGPL and AGPL are out. Enforce in CI with `cargo deny` and an npm license check.
- Help > Third-Party Licenses shows the license texts of everything that ships. `npm run notices` writes them, and CI fails if one is missing.
- Keep the project off employer accounts, devices, time and data.
- Check trademarks, both stores and domains for the name before Phase 5.

## 10. iPhone and iPad

Not in version 1.0.

- **iPad:** a sensible second release. Tauri 2 supports iOS, but touch editing, the on-screen keyboard and the Files app need their own design and testing.
- **iPhone:** skip. This tool does not suit a phone.
- **For now:** keep detection, text tools and encoding code free of desktop assumptions. Do no other iOS work.

## 11. Reusable foundation

Do not build a framework up front. With one app, we would be guessing what the next one needs.

1. **During Quillrack:** put likely reusable code in `shared/`. It must not import anything specific to Quillrack. Candidates: settings, theming, command registry and palette, window state, `FileAccess`, logging, error display, About window, updater, build channels.
2. **As we go:** record repeatable steps in `docs/playbook.md`, such as setup, signing, store submission and mistakes to avoid. Record what another app should do differently, and which parts it could take over, in `docs/lessons.md`.
3. **After 1.0:** copy the parts that proved useful into a private `app-template` repo with CI, a starter `CLAUDE.md`, the playbook and the lessons.
4. **With app two:** start from the template. Publish shared packages only once two apps need the same code.

Never delay a Quillrack feature to make it more general.

## 12. Roadmap

Each phase ends with something usable. Do not start the next until its exit test passes. Phase 3 is an exception, with rules that keep it apart from the trial of Phase 2 (`docs/decisions/0017-phase-3-order.md`).

**Phase 0: Prove the stack.**
Bare Tauri window with CodeMirror. Open and save one file. Measure start time and 10, 50 and 100 MB files on Windows and macOS. CI builds on both. On the Mac, sign locally with the sandbox entitlement (try an ad-hoc signature first), then prove that the app can open a file, save it safely, restart and reopen it.
*Exit:* measurements recorded, sandbox test passed, and a decision record that keeps or changes the stack.

**Phase 1: Trustworthy files.**
Rust file layer behind `FileAccess`, encodings, line endings, safe saves, fixture tests, tabs, native menus, command registry, status bar.
*Exit:* every fixture round-trips byte for byte on both systems.

**Phase 2: Daily driver.**
Session restore and crash recovery, change detection, language detection, find and replace, themes, settings, command palette, recent files.
*Exit:* Cameron uses it instead of Notepad++ for a week without losing anything.

**Phase 3: Power editing.**
Line operations, column mode, custom grammars (Batch, Terraform, Bicep, KQL), bookmarks, find in folder.
*Exit:* Cameron does these jobs in Quillrack for a week, without going back to Notepad++ for one of them.

**Phase 4: IT toolkit.**
Built-in tools from section 3, compare, log mode, CSV view. At the end, decide whether split view and macros are still missed.

**Phase 5: Release.**
Name check, developer accounts, pricing decision, in-app purchase, sandboxed store builds, saving in `AppData` in the MSIX package (trap 14), TestFlight, file associations, command line, printing, accessibility pass, icon, privacy policy, store listings.
*Exit:* approved in both stores.

**Phase 6: Extract the template.**
Build `app-template` from `shared/`, the playbook and the lessons.
*Exit:* a new app builds, signs and passes CI from the template within a day.

### Signing for direct download

Only needed if we offer downloads outside the stores.

- **macOS:** Apple Developer account plus notarization.
- **Windows:** unsigned installers trigger SmartScreen. Compare Azure Artifact Signing with a standard certificate.

## 13. Open questions

Suggested defaults apply until Cameron decides.

| Question | Default |
|---|---|
| Is the Mac Apple Silicon or Intel, and which macOS version? | Decided: Apple Silicon, macOS 26 or later; ship a universal build |
| Offer a direct download as well as the stores? | Decide in Phase 5 |
| Pricing? | Free core with a one-time toolkit unlock |
| Oldest supported systems? | Decided: Windows 11 and macOS 15 (`docs/decisions/0003-identifier-and-minimum-os.md`) |
| App identifier? | Decided: `dev.quillrack.editor` (same record); can change until registered with a store |

## 14. Kickoff prompt

Paste into a new Claude Code session, in Plan mode, with the repo open:

```
Read CLAUDE.md and docs/HANDOFF.md in full before doing anything else.

We are starting Phase 0 only. First:
1. Check which prerequisites are installed (Git, Node LTS, Rust, and the Tauri
   2 build tools for this OS). List what is missing, with install commands.
   Do not install anything without asking.
2. Challenge the handoff. Tell me about anything you think is wrong, risky or
   missing, especially the stack choice, the known traps and the Mac App Store sandbox.
3. Ask me the open questions in section 13 that affect Phase 0.

Then write a Phase 0 plan: files to create, dependencies with licenses, how you
will measure startup and large-file performance, how you will prove file access works
inside the macOS sandbox, the CI workflow for Windows and macOS, and how we will know the phase is finished.

Stop after the plan and wait for my approval. Do not start Phase 1 work.
```

For later sessions:

```
Read CLAUDE.md and docs/HANDOFF.md, then check git log and docs/decisions.
Tell me where we are in the roadmap and what remains in this phase. Propose
the next small piece of work and wait for my go-ahead.
```
