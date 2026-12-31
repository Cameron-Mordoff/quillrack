# 0017: Phase 3 starts during the trial week, without split view and macros

Date: 2026-12-30
Status: accepted

## Decision

- **Phase 3 starts before the exit test of Phase 2 has passed.** This is an exception to the rule in the handoff.
- **Split view and macros move behind Phase 4.** Then we decide if anyone still misses them.
- **Find in folder does not replace.**
- **Phase 3 gets an exit test**, which it did not have: a week of doing these jobs in Quillrack, without going back to Notepad++ for one of them.

## Why

- The trial of Phase 2 takes a week in which there is nothing to build. The rule is there so that problems do not pile up, and the points below take care of that.
- The toolkit of Phase 4 is the reason to choose this editor. Split view and macros would delay it.
- The app has one editor today, and the code that keeps tabs and unsaved text depends on that. Split view would change this code in the week that is meant to prove it.
- Several cursors, replacing with a regex, column mode and the line tools already do much of what macros are used for.
- Replacing in a folder changes many files at once, and there is no undo for that. It is the biggest risk to our first rule and needs a plan of its own.

## How the two phases stay apart

- The trial build gets nothing from Phase 3.
- A problem from the trial comes first. It is fixed on a branch of its own, and there is a new trial version. If text was lost or a file was damaged, the week starts again.
- `v0.3.0` has Phase 2 only. The branches of Phase 3 are merged after that tag.
