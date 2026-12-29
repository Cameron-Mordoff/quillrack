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
- A command must not run from both the page and the menu. The app test has to check that.

## Not tested yet

What happens when something other than the editor has focus. Check this when the real menus are built.
