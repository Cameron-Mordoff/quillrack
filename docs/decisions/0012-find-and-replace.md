# 0012: Find and replace

Date: 2026-12-29
Status: accepted

## Decision

A bar above the text finds and replaces in the visible tab. All searching happens in a web worker, which has its own copy of the text. The window never waits for it, and a pattern that takes too long is stopped.

| | Windows | macOS |
|---|---|---|
| Find | Ctrl+F | Cmd+F |
| Replace | Ctrl+H | Cmd+Option+F, because Cmd+H hides the app |
| Next, previous | F3, Shift+F3 | Cmd+G, Cmd+Shift+G |
| Go to line, or `line:column` | Ctrl+G | Ctrl+G |
| Match case, whole word, regex, only in the selection | Alt+C, W, R, L | Cmd+Option+C, W, R, L |

In the bar, Enter goes to the next match or replaces, Shift+Enter goes back, Ctrl+Enter (Cmd+Enter) replaces all, and Escape closes it.

## Why a worker

JavaScript cannot interrupt a regular expression. `^(a+)+$` on a line with 60 letters would take years, and in the page it would freeze the window with all unsaved text in it. A worker can be ended from outside.

- **The time limit** is 5 seconds, plus 0.1 seconds per MB of text. After that, the bar says that the pattern was stopped. Typing in the text does not start it again.
- **A new search** does not wait for that. After about half a second, it replaces one that is still running.
- **Apple's engine gives up by itself** after a number of steps, and then says that nothing matches. Replace All would skip lines without a word. So on macOS, every "nothing found" is checked with a second search in which the end of the text always matches. If that finds nothing either, the bar says that the pattern takes too long.
- **The worker gets the whole text once.** After that it gets only the changes. It drops its copy 30 seconds after the bar was closed.

## How patterns work

- **JavaScript's syntax**, with the `u` flag so that an emoji counts as one character. If a pattern is invalid only because of that flag, such as `{"a"` or `\-`, it runs without it.
- **A pattern stays within one line unless it contains `\n`**, as in VS Code. Otherwise `\s+$` would match line breaks too, and removing spaces at the end of lines would join lines.
- **`\n` matches every kind of line break**, and so does `\r\n`. A new line break gets the ending of its line, so mixed files stay as they are (see 0005).
- **What follows the last line break is not a line**, as in `sed`. Replacing `$` with `;` does not add a `;` at the end of the file.
- **In a replacement**, `$1`, `${1}`, `$<name>`, `${name}`, `\1` and `$&` work, which covers the habits from PowerShell, .NET, JavaScript and `sed`. What is not a group stays as it is, such as `${HOME}`.
- **The selected part counts as a text of its own**, so `^` and `$` also match at its ends.

## Limits

More than 2 million matches are not counted or replaced, and the bar says so. Replacing 1.6 million in a 100 MB file worked, and the app used up to 3.1 GB of memory for it.

Measured on the Windows PC (i7-12700K), release build, one run each, without highlighting:

| | 10 MB | 100 MB |
|---|---|---|
| First search, including the copy for the worker | 0.06 s | 0.24 s, window blocked for 0.17 s |
| Search for a word | 6 ms | 31 ms |
| Search with a regex | 34 ms | 0.32 s |
| Typing with the bar open, p95 | 0.7 ms | 0.7 ms |
| Replace All | 8,125 matches: 0.05 s | 80,600 matches: 0.37 s, blocked for 0.33 s |

During an endless pattern, the longest pause while typing was 12 ms.

## Not chosen

- **`@codemirror/search`:** it searches in the page, so it could not stop a pattern. Without that part, little of it was left, so it is not a dependency.
- **Searching in Rust:** its `regex` crate cannot freeze, but it has no lookaround and no backreferences, and the text would have to go to Rust first. Find in folder has to decide this again (trap 8 in the handoff).
- **Loading the bar on demand:** the first keys after Ctrl+F could then still go into the text. Only the worker loads on demand.

## Not covered

- **A pattern without the `u` flag** finds nothing where it would cut an emoji in half.
- **Several cursors:** only the main selection counts until multiple cursors arrive.
