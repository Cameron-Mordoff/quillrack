# 0016: Command palette, recent files, drag and drop

Date: 2026-12-30
Status: accepted

## Decision

- **Command palette** with Ctrl+Shift+P on Windows and Cmd+Shift+P on macOS, also in the View menu. It lists every command with its shortcut.
- **Recent files** in File > Open Recent and in the palette. Clear Recent Files empties the list.
- **Files dropped on the window** open in tabs.

There is no new dependency.

## Command palette

- **Order:** the commands picked here last, then the recent files, then everything else in the order of the menus. This stays for the next start.
- **Search:** words can be in any order and incomplete, so `tog com` finds Toggle Comment. Initials work too, such as `ww` for Word Wrap. For a recent file, the folder counts as well.
- **A command acts on the text**, even if the palette was opened from the search bar. Escape leads back to where the user was.
- **Commands that only make sense in a certain place are not listed**, such as those of the search bar.
- It opens in 8 ms and shows the matches in less than 20 ms (i7-12700K, 266 entries).

The example in the settings for a shortcut of your own was Ctrl+Shift+P for Pin Tab. It is Ctrl+Shift+Y now, because the palette uses the other one.

## Recent files

- **The last 15 files** that were opened, dropped, reopened or saved under a new name. Files of the app itself, such as the settings, are not in the list.
- **A deleted file leaves the list** when someone picks it, with a message. It stays if its folder is missing too, because then the drive may just not be connected.
- **On a Mac, the list keeps a bookmark for each file**, as the session does. Without it, the sandbox would not let the app open the file after a restart. A file that was moved is still found.
- **A file in the Trash counts as deleted.** The bookmark finds it there too, and until the test on the Mac, Quillrack opened it. What is saved there is gone as soon as the Trash is emptied. The same goes for tabs that come back after a restart, and for Reopen Closed File.
- **The list is in `recent.json`** in the data folder of the app. It has the paths of files and the names of commands, and nothing of what is in the files. A damaged file counts as an empty list.

## Dropping files

- **The page never gets the paths.** Rust receives them from the system, keeps them, and tells the page that there is something to open. The page then gets documents, as after the open dialog.
- **A folder, or a file that cannot be opened, is named in a message.** The others open anyway.
- **While a file is still being opened**, dropped files wait for their turn.

## The focus stays where the user went

A file can take a while to open. Until now, it took the focus as soon as it was there. If the user had opened the palette or the search meanwhile, the next keys would have gone into the new file. Now a file takes the focus only if the user did not go to a field since then.

## Tested by hand

On 2026-12-30 on Windows 11, with the normal release build: a text file and a folder dropped from Explorer, a command picked in the palette, a closed file opened from File > Open Recent, and the list after a restart. All of it worked.

On 2026-12-30 on macOS 27.2.1 (Apple Silicon): `npm run mac:sandbox` with a real drop from Finder, where the dropped file could be opened and saved again after a restart. With the normal release build: files and a folder dropped from Finder, a command and a file picked in the palette, the list after a restart, and a file that was renamed in Finder. All of it worked. A file in the Trash was opened there, which led to the rule above. With that rule, a deleted file leaves the list, and a tab with unsaved text comes back with a message.

## Not chosen

- **The recent files of the system** (the Jump List on Windows, and the Dock and Apple menus on macOS). They need code for each system, and the list in the app does the job. We can add them later.
- **Recent files in a list of their own**, as with Ctrl+P in VS Code. The palette has them already.

## Not covered

- **Dragging text with the mouse**, inside the text or from another program, does not work. Tauri takes every drop for itself as soon as the app wants to know the paths of files. It did not work in earlier versions either.
- **Dropping a shortcut (`.lnk`)** opens the shortcut file itself, and not the file that it leads to.
- **Dropping from Explorer while Quillrack runs as administrator.** Windows blocks that for every program, and the mouse shows a stop sign. It also happens if Quillrack was started from a terminal that runs as administrator. The title bar says `[Administrator]` then.
