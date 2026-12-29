# 0006: Saving swaps the file, and writes in place only when it must

Date: 2026-12-29
Status: accepted

## Decision

A save writes a complete new file and swaps it in as one step. If that is not possible, the save writes into the existing file, after making a backup.

| Case | How it is saved |
|---|---|
| Normal file | Swap |
| File with more than one name (hard links) | In place. A swap would leave the other names with the old contents |
| File that may be changed but not deleted | In place. A swap counts as deleting |
| Folder that allows no new files (Windows) | In place |
| New file, or Save As to a new name | Written directly, and removed again if that fails |
| Save As to an existing file | Same as saving that file |

If the new contents cannot be written completely, for example because the disk is full, the in-place way is not tried.

## Writing in place

1. Copy the original to `backups` in the app's own data folder, and read the copy back.
2. Write the new contents, and read them back.
3. If that fails, write the original back.
4. Remove the backup, unless the original could not be restored. The error then says where the backup is.

This is not one step, so a power cut can leave a half-written file. The backup is then still there, and the app says so the next time it starts. It keeps saying so until the backup is moved or deleted. Phase 2 can offer to restore it.

## Temporary files

The new file holds the contents before it has the permissions of the original. So it starts with access for its owner only, and gets the original's permissions with the swap. `backups` is in the user's private data folder.

## Not covered

- **The owner of a file.** We have not tested whether a swap keeps it when someone else owns the file.
- **Cloud-synced folders.** Not tested yet.
- **Hard links on some network shares.** A Samba NAS we tested says that a file has one name when it has two. Quillrack then cannot know about the other name and swaps the file, so the other name keeps the old contents. Nothing on the client can find this out. Windows file sharing reports the names correctly.
