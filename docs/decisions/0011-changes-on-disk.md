# 0011: When another program changes an open file

Date: 2026-12-29
Status: accepted

## Decision

Quillrack looks at the size and date of every open file every two seconds, and when the user comes back to the window. It reads a file only if one of the two is new, and compares the contents, so a file that was only touched is no change.

| What happened | Without unsaved changes | With unsaved changes |
|---|---|---|
| The file changed | The tab shows the new version and says so. Undo brings the old text back | A bar offers "Reload" and "Keep Mine". Nothing happens before that, and saving is refused |
| It changed into a binary file | The same, but read-only and without undo | Only "Keep Mine", because undo would not work after a reload |
| It is larger than 256 MB now | The old text stays, and the tab says so | The same |
| It was deleted or moved, or its drive is gone | The text stays and counts as unsaved from now on. Saving asks before it writes the file again | The same |
| It is back as it was | Nothing is left to say | The same |

- **Reload** is a change like any other, so one undo brings the user's version back.
- **Keep Mine** writes nothing. It allows the next save to replace the version the user was asked about, and only that one. After one more change, it asks again. The answer survives a restart.
- **The cursor and the view** stay where they were. Only the part between the first and the last difference is replaced.
- **The encoding:** if the user picked one for this file, the new version is read the same way. Otherwise it is worked out again.

A save still compares the whole file right before it writes. Checking every two seconds is only there to tell the user early.

## Why a deleted file counts as unsaved

The tab may then have the only copy of the text. So closing it asks, and the text is kept for the next start like other unsaved text.

## Why typing during a reload is safe

Rust reads the new version and keeps it beside the old one. The page puts it into the tab only if nothing was typed until that very moment. Rust hears about it after that, and refuses to save until then. The test types at the moment of a reload 40 times.

## Large files that change all the time

A log that keeps growing would be read and shown again without end. So after each reading and each reload, Quillrack leaves the file alone for ten times as long as that took.

Measured on the Windows PC (i7-12700K, NVMe), when another program adds a line. The time until the next check is not included. Median of 10 times for 10 MB, and of 2 for 100 MB:

| File | New line visible after | Window blocked for |
|---|---|---|
| 10 MB | 0.12 s | 0.05 s |
| 100 MB | 1.5 s | 0.8 s |

Undo keeps at most 32 million characters of earlier versions per tab. After that, it leads back to the last version only.

## Network shares

- A share that is offline takes about 21 seconds to say so on Windows, and answers at once after that. So the checks have threads of their own, and the visible tab does not wait for the others. Saving waits for the share before it takes the lock that recovery needs too.
- Windows reports an offline share the same way as a missing file. If the folder is missing too, the message says that the drive may not be connected.
- Windows remembers the size and date of files on a share for a few seconds, so a change there can show up later.

## Not chosen

- **Notifications from the system** (the `notify` package): one more dependency, and they are not reliable on network shares.
- **Comparing both versions:** comes with the compare tool in Phase 4.

## Not covered

- **A change that keeps both size and date** is noticed only when saving.
- **A file that a program is still writing** can show up half-finished, and complete two seconds later.
