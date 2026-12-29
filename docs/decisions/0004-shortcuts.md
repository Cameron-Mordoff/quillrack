# 0004: The page handles every shortcut

Date: 2026-12-29
Status: accepted

## Decision

The page listens for shortcuts and claims each one it knows with `preventDefault()`. The native menu shows the same shortcut and also has it registered, but the page is what runs the command.

## Why

We pressed real keys with the cursor in the editor and counted who received them (`npm run shortcuts`):

| | Page claims the key | Page ignores the key |
|---|---|---|
| Windows 11, WebView2 159 | Page only | Page only |
| macOS 27, WKWebView | Page only | Page and menu |

On Windows the menu never receives a shortcut while the editor has focus, so the menu cannot be in charge. On macOS the menu runs only what the page did not claim. Claiming the key therefore runs a command exactly once on both systems.

## What it requires

- Every shortcut in a menu must also be in the command list that the page uses. If one is missing, it does nothing on Windows.
- A command must not run from both the page and the menu. `npm run e2e` checks that the page runs and claims every shortcut, and `npm run shortcuts` checks it with real keys and the real menu.
- Shortcuts have to work when something else in the window has focus, such as a list in the status bar. The page therefore also listens on the window, for keys that the editor did not get.

## How it is built

- `src/shared/commands.ts` holds the list of commands and turns it into shortcuts and menu entries. `src/lib/commands/commands.ts` has Quillrack's commands and its menu.
- The page sends the menu to Rust before it draws anything. Rust builds it and reports what was picked.
- Cut, Copy, Paste and what macOS expects in every app are native items. On Windows, the first three press the real keys, so the page never sees the menu pick.
- Exit on Windows is the native Close item. The native Quit item would end the app without asking about unsaved changes.
- Menu items are never grayed out. A command that cannot run says why in the status bar.

## Tested with the real menus

On 2026-12-29 we ran `npm run shortcuts` on Windows 11 and macOS 27. Every shortcut ran its command exactly once, with the focus in the editor and in the status bar. So did picks in the menu, and Cut and Paste from the menu worked.
