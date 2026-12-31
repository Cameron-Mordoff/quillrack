# Settings

Open them with Ctrl+, (Cmd+, on a Mac), or from the File menu on Windows and the Quillrack menu on a Mac. Everything is in one file, which you can also edit by hand or copy to another computer:

| System | File |
|---|---|
| Windows | `%LOCALAPPDATA%\dev.quillrack.editor\settings.json` |
| macOS | `~/Library/Application Support/dev.quillrack.editor/settings.json` |

**Open Settings File** in the same menu opens it in a tab. If there is none yet, it makes one with all the defaults. A change applies as soon as you save, or within two seconds if another program saves it.

| Setting | Default | Values |
|---|---|---|
| `theme` | `"system"` | `"system"`, `"light"`, `"dark"` |
| `fontFamily` | `""` | A font, or several separated by commas. The first one that is installed is used. Empty for the usual one |
| `fontSize` | `13` | 6 to 72 |
| `tabWidth` | `4` | 1 to 16. How wide a tab is, and how many spaces one step of indentation has |
| `insertSpaces` | `true` | Whether the Tab key inserts spaces or a tab |
| `wordWrap` | `false` | Wraps long lines at the edge of the window |
| `showWhitespace` | `false` | Shows spaces, tabs, special spaces and invisible characters |
| `newFileEncoding` | `"UTF-8"` | Such as `"UTF-8 with BOM"`, `"UTF-16LE with BOM"` or `"windows-1252"` |
| `newFileLineEnding` | `"system"` | `"system"` (CRLF on Windows, LF on a Mac), `"lf"`, `"crlf"` |
| `autoReload` | `true` | Shows the new version if another program changes a file. If off, a bar above the text asks. With unsaved changes, it always asks |
| `keepUnsavedText` | `true` | Keeps a copy of unsaved text for the next start, also after a crash. If off, the copies are deleted, quitting asks what to save, and a crash loses unsaved text |
| `shortcuts` | `{}` | See below |

`newFileEncoding` and `newFileLineEnding` are only for new files. A file that you open keeps what it has. The same goes for indentation: if a file is indented already, it keeps its style, and the status bar shows which one that is.

## Shortcuts

Add the ID of a command and its new shortcut. An empty text takes the shortcut away. The settings window lists the IDs under **All commands**.

```json
{
  "shortcuts": {
    "tab.pin": "Ctrl+Shift+P",
    "file.reopen": ""
  }
}
```

- Use `Ctrl`, `Cmd`, `Alt` (or `Option`) and `Shift`. `Mod` means Ctrl on Windows and Cmd on a Mac. On Windows, `Cmd` counts as Ctrl too, so the same file works on both.
- Other keys are written as `F5`, `Up`, `PageDown`, `Home`, `Delete`, `Space` and so on.
- A shortcut needs Ctrl, Cmd or Alt, unless it is a function key. The keys for cut, copy and paste cannot be used.
- If another command has the shortcut already, yours is reported and ignored. To swap two, change both.

## If something is wrong in the file

Quillrack never overwrites a file it cannot read, and it always starts.

- **A mistake in the JSON:** the status bar says in which line. The settings from before stay, or the defaults if the app has just started. The settings window cannot change anything until the mistake is gone.
- **A value that cannot be used:** only that one gets its default. All of them are listed at the top of the settings window.
- **Comments** are not allowed in the file.
