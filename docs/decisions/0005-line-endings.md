# 0005: The editor keeps track of line endings

Date: 2026-12-29
Status: accepted

## Decision

Rust detects the line endings when it opens a file. After that, only the editor knows them. On save it sends the text with the exact line breaks to write, and Rust changes nothing but the encoding.

The code is in `src/lib/editor/line-endings.ts`. It stores the most common ending of the file and marks only the lines that differ, so a file with one kind of ending costs nothing extra.

## Why

- CodeMirror turns every line break into `\n`. Someone has to remember what they were, and only the editor sees each edit and each undo.
- Rust used to put the endings back, which works only if all lines end the same way. Keeping that for normal files and adding a second way for mixed files would mean two paths that can disagree.

## Rules

- A line you don't touch keeps its ending.
- A new line break gets the ending of the line it is added to. The last line has none, so it uses the one above.
- Undo and redo restore the endings together with the text.
- Converting changes every line, only when the user asks, and is one undo step.
- If an edit leaves an LF directly after a CR, the CR is written as CRLF. Otherwise the two would be read as one line break, and an empty line would disappear.

## What to watch for

- **Tools that replace the whole text**, such as sorting lines or formatting JSON, would give every line of a mixed file the same ending. They must change only what is different, or tell the user.
- A line that is moved, or cut and pasted, gets the ending of the place it lands in.
- Rust can no longer notice wrong line endings. The tests do that: random edits are compared with a simple model, and `npm run e2e` compares bytes on disk.
