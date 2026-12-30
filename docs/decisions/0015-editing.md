# 0015: Editing basics

Date: 2026-12-30
Status: accepted

## Decision

Word wrap, zoom, visible whitespace, folding, matching brackets, automatic indentation and several cursors all come from the CodeMirror packages that we already have. There is no new dependency. Everything is in the menus.

| | Windows | macOS |
|---|---|---|
| Word wrap | Alt+Z | Cmd+Option+Z |
| Zoom in, out, reset | Ctrl+Plus, Ctrl+Minus, Ctrl+0, or Ctrl and the mouse wheel | Cmd+Plus, Cmd+Minus, Cmd+0 |
| Fold, unfold | Ctrl+Shift+[ and ] | Cmd+Option+[ and ] |
| Cursor above, below | Ctrl+Alt+Up, Down | Cmd+Option+Up, Down |
| One more cursor with the mouse | Ctrl+click | Cmd+click |
| Add the next place with the same text | Ctrl+D | Cmd+D |
| Select all places with the same text | Ctrl+Shift+L | Cmd+Shift+L |
| Take the last cursor back | Ctrl+U | Cmd+U |
| Matching bracket | Ctrl+Shift+\ | Cmd+Shift+\ |

These are the keys of VS Code where it has one.

## Indentation follows the file

- **What one step is** comes from the first 2,000 lines of the file: a tab, or the number of spaces that lines go deeper most often. The status bar shows it, and it can be changed there for this tab. The settings only count for new files and for files without any indentation.
- **The next line starts where the last one did.** It goes one step deeper after an opening bracket, after `:` in YAML and Python, after `then`, `do` and similar in shell, and after a start tag in XML and HTML. A closing bracket goes back to the line of its opening one.

CodeMirror would leave the second part to the parser of each language. We compared both on about 5,000 pairs of lines from files on this PC. This is how often the suggestion was what the file has, without the places where the file goes back to the left:

| | Parser | Our rules |
|---|---|---|
| PowerShell | 88% | 99% |
| YAML | 59% | 91% |
| Shell | 73% | 91% |
| XML | 82% | 95% |
| Python | 93% | 99% |
| JavaScript | 98% | 100% |
| JSON | 99% | 100% |
| HTML | 77% | 75% |

Only HTML came out slightly worse. Many HTML files on this PC are generated pages that indent without a clear rule, so neither way does well there. The numbers for shell (193 pairs) and Python (71) are less certain than the others.

## Folding

- **CodeMirror knows the blocks** of JSON, YAML, XML, JavaScript and a few others. PowerShell, shell and many more have only colors, so there a line can be folded if the next one is deeper. That also works in plain text, such as for the lines below an error in a log.
- **Three more things can be folded:** sections in INI and TOML, headings in Markdown, and `#region` in PowerShell and C#.
- **Folding hides text, and never changes it.** Saving writes everything. A search match or a selection inside of a folded part opens it.
- **Fold All also folds the inner blocks**, so opening one shows an overview of what is in it.
- **Folds are not kept** for the next start.

## Whitespace

Spaces are dots and tabs are arrows. Special spaces get a red frame, and invisible characters are a red dot. Those come with text from websites, and a script then fails for a reason that nobody can see.

## Zoom and word wrap

- **Zoom is for a while**, for example to show something to others. It counts for all tabs until the app is closed, and the status bar shows it. The font size in the settings is for good.
- **Word wrap and whitespace are settings**, so they stay. The menu has a check mark for each.

## Limits

Measured on the Windows PC (i7-12700K), release build:

| | Result | Limit |
|---|---|---|
| Word wrap in 100 MB | 2.3 ms per key (p95) at most, as without it | None |
| Folding one block in 100 MB | 7 ms | None, but a block found by its indentation can have 10,000 lines at most |
| Fold All | 0.4 s in 2 MB, 1.8 s in 10 MB, 21 s in 100 MB | 5 million characters |
| Typing with many cursors | 0.08 s per key with 1,000, and 5 s with 8,000 | Select All Occurrences stops at 1,000 and suggests Replace |

So the handoff's plan to turn off wrapping and folding above 20 MB is not needed.

Start time is 0.39 s (median of 10), as before.

## Every action is a command

CodeMirror brought keys that no menu showed, such as Alt+Up to move a line. They worked since the first version. Now they are commands with a menu entry like everything else, in Edit > Lines. A key for the text does nothing while someone types into a field such as the search.

A few that nobody would find are gone: moving and selecting by syntax (Alt+Left, Alt+Right, Ctrl+I), indenting a selection by the rules of its language (Ctrl+Alt+\), redoing a cursor movement (Alt+U), and a switch that makes Tab move the focus (Ctrl+M). Escape and then Tab still does the last one.

## Tested by hand

On 2026-12-30 we pressed all 23 new shortcuts on Windows 11 with `npm run shortcuts`, and each one ran its command exactly once. Ctrl and a real mouse wheel changed only the size of the text.

The same day, all app tests and the 23 shortcuts passed on macOS 27 (M4). Indentation, folding, Cmd+click, whitespace, zoom and word wrap also worked there by hand.

## Not chosen

- **Closing brackets by themselves.** It was not in the plan, and many people turn it off. The package for it is already installed with the languages, so it can become a setting if you miss it.
- **Indenting deeper by guesswork**, such as after `fi` or `;;` in shell. What is right depends on lines further up, and a wrong guess is worse than none.

## Not covered

- **Column mode** (a rectangle of text) comes in Phase 3, as planned.
- **Comments in INI and Nginx:** CodeMirror does not know their comment signs, so Toggle Comment says that it cannot do it.
- **Wrapped lines start at the left edge**, not below the text of their line.
- **Zoom with the wheel on a Mac:** macOS uses Control and the wheel itself.
