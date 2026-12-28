# 0003: App identifier and minimum systems

Date: 2026-12-27
Status: accepted

## App identifier: `dev.quillrack.editor`

The handoff's placeholder, `dev.quillrack.app`, ends in `.app`. The Tauri CLI warns against that because it conflicts with the macOS bundle extension.

The macOS sandbox container and the app data folder are named after the identifier, so changing it later strands user data. It can still change until the app is registered with either store.

## Minimum systems: Windows 11 and macOS 15

The handoff suggested macOS 14. We cannot test it: the development Mac runs macOS 26 or later, and GitHub offers only macOS 15 and 26 runners. We do not claim support for a system we have not run on.
