# Lessons for the next app

What building Quillrack taught us that a later app can use. It is written for whoever starts that app, and for the Claude session that helps.

- **This file** says what to do differently, and why. Each lesson names what happened here.
- [`playbook.md`](playbook.md) has the steps: setup, builds, tests, releases, store packages.
- [`decisions/`](decisions) has the reasons behind each choice in detail.

Add a lesson in the same change that taught it. A lesson belongs here only if it would also help an app that is not a text editor. After 1.0, this file and the playbook go into the `app-template` repo (handoff section 11).

## Starting an app

1. **Write a handoff document first.** It says what to build, what not to build, in which order, and how to know that a phase is finished. Quillrack's also has a list of what we are not building and a list of known traps, so nobody has to find them out twice.
2. **Put the rules that must never be broken in `CLAUDE.md`**, few and in order of importance. With "never corrupt a file" on top, many small questions answer themselves.
3. **Try the riskiest things first, and nothing else.** Phase 0 only had to prove speed with large files and file access in the macOS sandbox. Both could have ruled out the stack.
4. **Settle the names early.** The app identifier names the data folder, so changing it later strands the user's data. Do not end it in `.app`. Check the name, the domain and trademarks before there is an icon. We did that late.
5. **Choose the minimum systems by what you can test.** We dropped macOS 14, because we have no machine with it.
6. **Try every store package early.** A short trial with an MSIX package showed that saved files can vanish in some folders (0008). Found just before a release, that would have been expensive.

## Working with Claude

- **Plan, approve, build, one step at a time.** One branch per step, and a phase has about ten of them. Each one ends with something that can be tried.
- **Write a decision record per step**, with "Not chosen" and "Not covered". The next session does not remember the discussion, and neither do you after a week.
- **Say which actions need your OK**, such as commits, pushes, releases, new dependencies and deleting. Everything else can go on without waiting.
- **Ask for numbers, and where they come from.** Several of our guesses were wrong. The plan was to turn off word wrap in large files, and measuring showed no need for it. A number in decision 0014 was wrong too, and we only noticed when we measured it again.
- **A passing test proves little until it has failed once.** Break the code on purpose and see if the test notices. Also check the date of a log: we once read results from an old run.
- **Test on real machines, as a stage of its own.** Push first, then go through it one step per message, with what you should see. Mixed into other work, it was unclear what to test and when.
- **Look at it yourself, too.** All tests passed while colors came in a second late during scrolling on the Mac. A person saw it at once, and now a test does.
- **Put anything longer than one line into an npm script.** It can be typed on another machine, and it is the same every time.
- **Name keys the way they are printed on the keyboard.** A Mac has Option, not Alt. Write "the equals key" rather than `=`.

## Testing a desktop app

- **Build the test tool into the app**, behind a compile-time feature that is never shipped. It runs steps in the real window and reports what is there. No extra framework was needed.
- **Never automate a real file dialog.** One such test went wrong and changed a personal file. The test build now takes names from a new temp folder and refuses everything outside it.
- **Test the crash, not only the save.** Kill the app while it types, and only its page, and compare what comes back.
- **Use real files.** Files from the PC found what invented examples did not, for language detection and for indentation.
- **A test that fails only sometimes has a reason.** One of ours passed eight times out of nine. The cause was a real bug: a file that was slow to open took the focus, and the next keys would have gone into it. Another failed once on the Mac and never on Windows, because of a file lock. Find the order of events that fails, and make a test that forces it.
- **Tests must not depend on speed.** Three of ours expected the parser to finish within 10 or 20 ms. They passed for a day, and then failed in every run on the same PC. Stop the clock in such a test. Another one read a message before it was there. Wait for what the test expects, and fail after some seconds. To find the others, run all tests once with a clock that jumps 100 ms each time someone looks at it.
- **Keep the hands off while the window has to stay in front.** A page hears nothing about the focus while another window has it. The tests should say so instead of failing with a riddle.
- **Try the worst input for anything that searches.** Our first search by initials took forever on a long name with many equal letters.
- **Give test builds an identifier of their own.** Then they have their own data folder, and run next to the installed app. Otherwise, starting a new build only brings the installed one to the front, or it works on real data.
- **Test by hand with normal rights.** An app that is started from an administrator terminal runs as administrator too, and Windows then blocks drops from Explorer. `explorer.exe <path to the app>` starts it with normal rights from any terminal. The title bar says `[Administrator]` otherwise.
- **Windows and macOS have different web engines.** The same page behaves differently. So far: when colors are drawn, how a runaway regex ends, and who receives a shortcut.
- **Measure release builds only**, one at a time, with the window visible.
- **Measure two sizes, not one.** Sorting 50,000 lines took 2.6 seconds, which looked just slow. 200,000 lines took 24 seconds, nine times as long for four times the lines. So the cause was not the amount of work, but a step that went through everything again for each change. Replace All goes through the same step, and its tests had not shown anything, because they are small.

## Tauri on Windows and macOS

| Surprise | What to do | More |
|---|---|---|
| A sandboxed Mac window stays blank without the network entitlement, even for local pages | Add it, and block the network with the content security policy | Handoff, section 9 |
| Tauri cannot remember file access in the Mac sandbox | Use security-scoped bookmarks, through `FileAccess` | `shared/file_access` |
| Tauri makes no MSIX packages | Pack it with `makeappx`. The Store signs it for free | 0008 |
| On Windows, a menu gets no shortcuts while the page has the focus | The page handles them all, and the menu only shows them | 0004 |
| To get the paths of dropped files, Tauri takes every drop. Dragging text or anything else inside the page then does not work | Use pointer events for dragging in the page, as our tabs do | 0016 |
| On a Mac, a bookmark follows a file into the Trash. A deleted file then opens again, and what is saved there is lost | Treat a file in the Trash as deleted | `shared/file_access` |
| On a Mac, a file lock can outlast closing the file, because a program that is being started has a copy of it for a moment | Unlock it explicitly | `session/folder.rs` |
| F5 and Ctrl+R reload the page, and unsaved input is gone | Turn off `browserAcceleratorKeys` | Playbook |
| Replacing a file can lose permissions, links or the file itself | Use `FileAccess` instead of writing directly | 0006 |
| JavaScript cannot stop a slow regex | Run it in a worker that can be ended | 0012 |
| A downloaded Mac app without any signature counts as damaged | Sign it ad hoc at least | Playbook |

## Costs

- **Private repos have a monthly limit of GitHub Actions minutes, and macOS jobs use it up fast.** The 2,000 included minutes for December ran out on the third day of work. Now CI runs for pull requests only, not for documents, and we test on our own machines before opening one.
- **Set a budget limit on GitHub** before the first workflow runs.
- **Check licenses from the first day.** A script fails if a dependency has a license that we do not allow, and another one writes the list that has to ship with the app. Adding this later means checking everything at once.

## What the next app could take over

Nothing in the `shared` folders knows anything about Quillrack.

| Part | Where | State |
|---|---|---|
| Search by parts of a name, for a command palette | `src/shared/find-by-name.ts` | Works. The palette itself belongs to Quillrack |
| List of commands with shortcuts and native menus | `src/shared/commands.ts`, `src-tauri/src/shared/menu.rs` | Works. The shortcuts use CodeMirror's key handling, so an app without an editor needs a small replacement |
| Shortcuts that the user can change | `src/shared/custom-keys.ts` | Works |
| Settings in a readable JSON file | `src/shared/json-text.ts`, `src-tauri/src/shared/settings_file.rs` | Works. The settings window belongs to Quillrack |
| Safe saving and access in the sandbox | `src-tauri/src/shared/file_access` | Works. `AppData` in the Store version is still open |
| Window size and place | `src-tauri/src/shared/window_place.rs` | Works |
| CI, draft releases, version check | `.github/workflows`, `scripts/check-version.mjs` | Works |
| License check and license list | `scripts/check-npm-licenses.mjs`, `scripts/notices.mjs`, `deny.toml` | Works |
| Icons, MSIX and Mac packages | `scripts/icons.mjs`, `pack-msix.ps1`, `pack-mac-app.sh` | Works. Signing for the stores is not done |
| Test tool | `scripts/harness.mjs`, `src/lib/harness.ts` | The idea carries over, but most steps are about text |
| Updates, purchases, store pages | | Not built yet |

## Before there is a framework

One app shows what worked once. Which parts are general shows only with the second one. So for now we collect: lessons here, steps in the playbook, code in `shared`. The template comes after 1.0, and packages that several apps share come when two apps need the same code.

To find out for the second app:

- How much of `CLAUDE.md` stays the same? That part becomes the starter version.
- Which steps did we do again by hand? Those become scripts or Claude Code skills.
- Which lessons did not hold? Remove them.
