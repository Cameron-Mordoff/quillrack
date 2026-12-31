# 0013: Settings

Date: 2026-12-29
Status: accepted

## Decision

One readable `settings.json` in the folder for app data holds everything. The settings window is only another way to edit it. [`docs/settings.md`](../settings.md) lists the settings.

- **Rust owns the file.** It reads and writes it, and says if it is valid JSON. The page knows what the settings mean. The one exception is the theme, which Rust also reads at the start, so that the window opens in the right colors.
- **The file is read every two seconds**, when the window gets the focus, and right after a save. A change applies to every tab at once.
- **The settings window changes only the one value.** Order, indentation, line breaks and unknown settings stay as the user wrote them.
- **A change by someone else is never lost.** Rust writes only if the file is still what the page has seen. Otherwise the page reads it again and repeats its change on top.
- **A link stays a link**, for people who keep their settings with their dotfiles.
- **The window is a panel beside the text**, so that every change shows at once. It loads when it is opened for the first time.

## Mistakes in the file

| | What happens |
|---|---|
| Not valid JSON, at the start | The defaults count |
| Not valid JSON, while the app runs | The settings from before stay, so the window does not change its colors in the middle of an edit |
| One value cannot be used | Only that one gets its default |
| A shortcut is taken | The command keeps its usual one |

Every mistake is reported with its line, and the file is never overwritten while it is not valid.

## Shortcuts

- They are changed in the file. The settings window only lists them.
- The page still handles all of them, and the native menu shows them (see 0004). If the menu cannot show a key, the command appears without it and the key still works.
- A shortcut without Ctrl, Cmd or Alt is refused, or that letter could not be typed any more.
- If two are the same, the last one in the file is ignored. This is repeated until none are left, because a command that gets its usual key back can cause another clash.

## Without recovery

`keepUnsavedText: false` deletes all copies of unsaved text and writes no new ones.

- **A copy is deleted only once its tab has the text.** This matters if the setting was changed while the app was closed: every unsaved text comes back once more first.
- **Quitting asks** about unsaved changes. The files themselves still come back at the next start.
- **If the file is broken at the start**, the default counts and unsaved text is kept. Losing work is worse than a copy that the user did not want.

## Defaults worth a look

- **The Tab key inserts four spaces.** YAML does not allow tabs, and PowerShell style guides ask for four spaces. Until now, Tab moved the focus out of the text. Escape and then Tab still does that. Since `0015-editing.md`, a file that is indented already keeps its own style.
- **A new settings file has all the settings in it**, so it explains itself. If a default changes in a later version, people with a file keep the old value.

## Not chosen

- **Comments in the JSON:** the file would need a parser of its own, and other tools could not read it.
- **Settings per folder or per language:** not needed so far. `.editorconfig` can be looked at with the languages.
- **A field to record shortcuts:** it is a lot of work for something that most people do once.

## Not covered

- **Restarting Windows without recovery:** not tested. Expect unsaved text to be lost.
- **Installed fonts:** a page cannot ask for a list, so the window suggests well-known ones that are there. Any other name can be typed.
- **The Microsoft Store version** may get a private copy of the folder (trap 14 in the handoff).
