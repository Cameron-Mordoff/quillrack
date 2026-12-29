# 0001: Tauri 2 with CodeMirror 6

Date: 2026-12-29
Status: proposed

## Decision

Keep the stack from the handoff: Tauri 2, Rust, CodeMirror 6 and Svelte 5.

## Why

Phase 0 tested the two things that could have ruled it out: speed on large files, and safe file access in the macOS App Sandbox. Both hold up on real hardware.

| Question | Windows 11 (i7-12700K) | macOS 27 (M4) |
|---|---|---|
| Warm start, target under 1 s | 0.45 s | 0.28 s |
| Open 10 MB, target under 1 s | 0.14 s | 0.04 s |
| Open 100 MB | 1.50 s | 0.26 s |
| Typing in 10 MB, highlighting off, target under 16 ms (p95) | 1.4 ms | 4 ms |
| Typing in 10 MB, highlighting on (p95) | 23 ms | 23 ms |
| Open, save, restart and reopen in the App Sandbox | Does not apply | Passed |

Every test file comes back byte for byte on both systems, or opens read-only. A failed save leaves the original unchanged. The Windows installer is 2 MB.

Cold start after a reboot is still to be measured. It would change this decision only if it took more than 2 seconds.

Details: `docs/measurements/phase-0.md`.

## What we accept

- **Highlighting is off by default above 2 MB.** Above that, typing near the end of the file misses the target on both systems.
- **Large files use a lot of memory:** about 1 GB on Windows and 1.9 GB on macOS for a 100 MB file.
- **We maintain the macOS file code ourselves.** Tauri has no support for security-scoped bookmarks, so `FileAccess` calls Apple's API through `objc2`, with a small amount of `unsafe` Rust.
- **The sandboxed app needs the network entitlement.** Without it the window stays blank. The app has no network code, and its content security policy blocks remote content.
- **Tauri does not build MSIX packages.** The Microsoft Store route needs its own packaging step. Test that before Phase 2.

## Alternatives

Electron with CodeMirror stays the fallback, because it keeps the frontend. We did not build it for comparison, since Tauri met the targets. The handoff covers the others.

## Not tested

- An Intel Mac. The universal build compiles, but has never run on one.
- macOS 15, our minimum. CI covers macOS 26, and the development Mac runs 27.
- Network shares and cloud-synced folders. These belong to Phase 1.

## Look at this again if

- a Tauri or system webview update breaks file access or typing speed, or
- Apple rejects the app for its web view or its entitlements.
