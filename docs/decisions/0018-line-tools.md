# 0018: Line tools

Date: 2026-12-30
Status: accepted

## Decision

There are two new menus, **Edit > Line Tools** and **Edit > Change Case**. All of it is in the command palette too.

| Command | What it does |
|---|---|
| Sort Lines A to Z, Z to A | Small letters come before their capitals: `apple`, `banana`, `Banana`, `Cherry` |
| Sort Lines by Number | `srv2` comes before `srv10`, and `10.0.0.9` before `10.0.0.12` |
| Reverse Order of Lines | |
| Remove Duplicate Lines | The first one stays. Lines have to be exactly the same, and the order does not change |
| Remove Empty Lines | Also lines with only spaces |
| Trim Spaces at Line Ends | |
| Join Lines, with Ctrl+J or Cmd+J | One space goes between them |
| Convert Indentation to Spaces, to Tabs | What someone types next follows the new style |
| Upper Case, Lower Case, Title Case | |

There is no new dependency.

## What a command works on

- **Line tools:** the selected lines, or the whole file if nothing is selected.
- **Join Lines:** the selected lines, or the line with the cursor and the one below. Joining a whole file is hardly ever what someone wants.
- **Change Case:** exactly the selected text, or the word at the cursor.
- **With several selections**, each one is sorted or cleaned up on its own.
- **A line that the selection only touches at its very start does not count.** Selecting whole lines often ends there.

The plan said "the whole file" for all of them. Join Lines and Change Case are different, because a wrong key would change every line.

## Rules

- **One undo step**, with the line endings of the file as they were.
- **What was selected stays selected**, so that the next tool can go on with it.
- **A message says what happened**, such as "3 duplicate lines were removed." or "The lines are in this order already."
- **The end of the file does not change.** A file that ends with a line break still does, and one without does not get one.
- **The order is the same on every computer.** It does not depend on the language of the system.

## Line endings

Decision 0005 warned about tools that replace the whole text. These change only what is different in each line.

- **If lines trade places**, as in sorting, the endings stay where they are. The third line of the file still ends as the third line did before.
- **If lines go away**, their endings go with them, and the others keep theirs.

This found a problem that was there before. In a file with mixed endings, the time for many changes at once grew with the square of their number: 2.6 seconds for 50,000 lines, and 24 seconds for 200,000. Replace All goes through the same code. Now everything is moved in one pass.

## Speed

In the real app on Windows (i7-12700K), in milliseconds, with undo after the slash:

| | 10 MB | 10 MB, mixed endings | 19 MB, mixed endings |
|---|---|---|---|
| Lines | 261,000 | 261,000 | 496,000 |
| Sort A to Z | 1772 / 1027 | 1906 / 1314 | 3529 / 2340 |
| Sort by number | 2467 / 1056 | 2652 / 1268 | 5065 / 2760 |
| Reverse | 1092 / 1141 | 1392 / 1347 | 2547 / 2362 |
| Remove duplicates | 197 / 94 | 261 / 147 | 487 / 294 |
| Remove empty lines | 128 / 126 | 181 / 153 | 357 / 227 |
| Trim | 602 / 595 | 660 / 735 | 1392 / 1500 |
| Indentation to tabs | 1303 / 953 | 1212 / 1097 | 2468 / 2163 |

The window does not react during that time. **More than 20 million characters are refused**, with a message to select a smaller part.

## For the toolkit in Phase 4

- The tools are in `src/lib/tools`. They get a list of lines and return one, and know nothing about the editor. With a text instead of a list, a tool could not say whether nothing is left or one empty line.
- `useTool` in `src/lib/editor/use-tool.ts` does the rest: what is selected, undo, line endings, the limit.
- These tools cannot fail. Those of Phase 4 can, for example with broken JSON, so they return a `Result`.

## Not chosen

- **One big change instead of one per line.** It would be faster in large files, but a mixed file would lose its endings, and the cursor its place.
- **Shortcuts for the other tools.** They are in the palette, and everyone can add their own in the settings.
- **Ignoring capitals when removing duplicates.** We can add it when someone needs it.

## Not covered

- **Sorting by a column**, or by dates in the middle of a line.
- **Title Case knows no grammar.** `VLAN of the office` becomes `Vlan Of The Office`.
- macOS: not tested yet.
