# 0010: Quitting keeps everything open

Date: 2026-12-29
Status: accepted. Replaces the part of decision 0007 about quitting.

## Decision

Quitting asks nothing. The next start brings back every tab with its order, pin, cursor, scroll position and unsaved text, and the window with its size and place. It uses the same files as recovery after a crash: see decision 0009.

| What the user does | What happens |
|---|---|
| Closes a tab with unsaved changes | It asks, as before |
| Quits, or closes the window on Windows | Everything is written down, then the app ends |
| Closes the window on macOS | The window is hidden, and the tabs stay open |
| Quits while nothing can be written, for example because the disk is full | It asks about every unsaved change, as before. The next start is empty |
| Closes the window while the page hangs (Windows) | After 5 seconds the app ends by itself if everything is written down. If not, it asks first |

An empty new file does not come back. Neither does the undo history.

## Tabs load when they are shown

At the start, Rust only hands over the list. It does not look at a single file, because one on a share that is offline could hold up the start for a long time. The tab that is visible is loaded, and every other one when the user goes to it.

A tab that is not loaded shows an empty text that cannot be edited. Rust refuses to save it, so that this emptiness can never get into the file.

Measured on the Windows PC (i7-12700K, NVMe), median of 5 starts:

| Tabs from last time | Window ready | Text visible |
|---|---|---|
| None | 0.45 s | 0.47 s |
| 20 files of 10 MB | 0.42 s | 0.55 s |

## What happened to the file meanwhile

| | Without unsaved text | With unsaved text |
|---|---|---|
| Nothing | The tab as it was | The same. One undo leads back to the file |
| It changed | The new contents | The unsaved text and a message. Saving refuses to overwrite the newer file |
| It is gone, locked or offline | An empty tab that says why, with a "Try Again" button | The unsaved text and the same button |

Trying again never replaces text that is in the tab. It only finds out what the file holds now.

## Pinned tabs

They stay to the left of all others, and cannot be closed before they are unpinned.

## The window

- Its place is in `window.json` beside the `session` folder, written when the app ends. After a crash, the place from the time before is used.
- If its title bar would not be on any screen, for example because a monitor is gone, the system decides where it opens.
- The size includes the frame. The menu bar is added after the window opens, and would otherwise make it a little smaller at every start.
- Full screen does not come back.

## Not covered

- **The cursor and scroll position after a crash** can be a few seconds old.
- **Several selections** come back as one cursor.
