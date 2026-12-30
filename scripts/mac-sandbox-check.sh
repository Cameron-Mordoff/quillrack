#!/usr/bin/env bash
# Proves that the app can open, save and reopen a file inside the macOS App Sandbox.
#
#   npm run mac:sandbox             You pick the test file in the real open dialog, and drop another one later.
#   npm run mac:sandbox -- --auto   For CI. An entitlement grants the one test file instead.
#
# It only ever touches a test file that it makes in a new folder in your home folder.
set -uo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
app="$root/src-tauri/target/${HARNESS_PROFILE:-release}/bundle/macos/Quillrack.app"
pick=dialog
if [ "${1:-}" = --auto ]; then pick=auto; fi
if [ ! -d "$app" ]; then echo "Build it first: npm run build:sandbox"; exit 1; fi

run=$(date +%Y%m%d-%H%M%S)
work=$(mktemp -d "$HOME/quillrack-check.XXXXXX")
file="$work/quillrack-check-$run.sh"
name=$(basename "$file")
trap 'chflags nouchg "$file" 2>/dev/null; rm -rf "$work"' EXIT

failed=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; failed=1; }
check() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1"; echo "      expected: $3"; echo "      got:      $2"; fi; }
contains() { if grep -q -- "$2" "$out"; then pass "$1"; else fail "$1"; sed 's/^/      /' "$out"; fi; }
buddy() { /usr/libexec/PlistBuddy -c "$1" "$2"; }

# Usage: sign <variant> [grant]
# Signs a copy of the app. The variants have their own identifiers, so they do not share a container.
#   grant  lets the app use the test file and its copy without a dialog. For CI only.
sign() {
  local variant=$1 extra=${2:-} plist="$work/$1.plist"
  copy="$work/$variant.app"
  id="dev.quillrack.editor.harness.$variant"
  if [ ! -d "$copy" ]; then ditto "$app" "$copy"; fi
  cp "$root/src-tauri/Entitlements.sandbox.plist" "$plist"
  if [ "$variant" = no-network ]; then buddy 'Delete :com.apple.security.network.client' "$plist"; fi
  if [ "$extra" = grant ]; then
    local key=':com.apple.security.temporary-exception.files.absolute-path.read-write'
    buddy "Add $key array" "$plist"
    buddy "Add $key:0 string $file" "$plist"
    buddy "Add $key:1 string $file.copy" "$plist"
  fi
  buddy "Set :CFBundleIdentifier $id" "$copy/Contents/Info.plist"
  codesign --force --sign - --options runtime --entitlements "$plist" "$copy" 2>/dev/null &&
    codesign --verify --strict "$copy"
}

# What other programs may do while the app has the file open.
lock() { chflags uchg "$file"; }
swap() { printf '%s\n' "$text" >"$work/new" && chmod 750 "$work/new" && mv "$work/new" "$file"; }
delete() { rm "$file"; }

# Usage: launch <scenario> <seconds> [lock, swap or delete]
# Starts the app, waits for its report, and quits it. Output goes to a file that this shell opened.
# The last argument is run as soon as the app has reopened the file.
launch() {
  local scenario=$1 seconds=$2 meanwhile=${3:-} pid
  out="$work/output.txt"
  QUILLRACK_HARNESS_SCENARIO="$scenario" QUILLRACK_HARNESS_ONLY="$file" QUILLRACK_HARNESS_PICK="$pick" \
    QUILLRACK_HARNESS_FORBIDDEN="$root/package.json" "$copy/Contents/MacOS/quillrack-harness" >"$out" 2>&1 &
  pid=$!
  for _ in $(seq 1 $((seconds * 2))); do
    if [ -n "$meanwhile" ] && grep -q '^HARNESS reopened=' "$out"; then "$meanwhile"; meanwhile=; fi
    if grep -q '^HARNESS report=' "$out" || ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 0.5
  done
  kill "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null
  grep -q '^HARNESS report=' "$out"
}

# Usage: append <word> [pause in ms] [true for Save As, which then opens the first file again]
append() { printf '{"kind":"append","files":["%s"],"line":"# %s","pause":%s,"copy":%s}' "$name" "$1" "${2:-0}" "${3:-false}"; }
# Usage: append_from <drop or recent> <word>
append_from() { printf '{"kind":"append","files":["%s"],"line":"# %s","pause":0,"from":"%s"}' "$name" "$2" "$1"; }
saved() { grep -q '"message":"Saved"' "$out"; }
# Without the quarantine mark, which macOS adds to every file that a sandboxed app saves.
attributes() { xattr "$file" | grep -v '^com.apple.quarantine$' | sort | tr '\n' ' '; }
quarantine() { xattr -p com.apple.quarantine "$file" 2>/dev/null || echo none; }
unmark() { xattr -d com.apple.quarantine "$file" 2>/dev/null; }
runs() { local message; if message=$("$file" 2>&1); then echo yes; else echo "no: $message"; fi; }
acl() { ls -le "$file" | tail -n +2; }
startup='{"kind":"startup","files":[]}'

echo "Quillrack sandbox check, $(date '+%Y-%m-%d %H:%M')"
echo "macOS $(sw_vers -productVersion) ($(sw_vers -buildVersion)), $(uname -m), file chosen by: $pick"
echo
# A shell script, because some quarantine marks stop a saved script from running.
text=$'#!/bin/sh\nexit 0'
printf '%s\n' "$text" >"$file"
chmod 750 "$file"
chmod +a 'everyone allow read' "$file"
xattr -w com.example.note kept "$file"
acl_before=$(acl)
echo "INFO  Gatekeeper: $(spctl --status 2>&1)"
attributes_before=$(attributes)
check "the test script runs before the app touches it" "$(runs)" yes

echo "1. The sandbox is on"
if [ "$pick" = auto ]; then sign main grant; else sign main; fi && pass "signed" || fail "signed"
launch "$startup" 30 && pass "the window draws" || { fail "the window draws"; sed 's/^/      /' "$out"; exit 1; }
contains "the app is in its own container" "^HARNESS sandbox=$id\$"
contains "a file nobody picked cannot be read" '^HARNESS forbidden=denied'

echo "2. Open and save"
if [ "$pick" = dialog ]; then
  echo "      >>> Pick this file in the dialog: $file"
fi
launch "$(append second)" 320 || true
text+=$'\n# second'
contains "the app saved the file" '"message":"Saved"'
contains "the app remembered the file" '^HARNESS remembered=yes'
contains "a file beside it cannot be created" '^HARNESS sibling=denied'
check "contents" "$(cat "$file")" "$text"
check "permissions" "$(stat -f %Lp "$file")" 750
check "access control list" "$(acl)" "$acl_before"
check "extended attribute" "$(xattr -p com.example.note "$file" 2>&1)" kept
check "no other attributes were added" "$(attributes)" "$attributes_before"
echo "INFO  quarantine mark: $(quarantine)"
if [ "$pick" = dialog ]; then
  check "the script still runs" "$(runs)" yes
else
  # CI's grant is not a choice by the user, and macOS blocks the script after this save. Step 4 decides.
  echo "INFO  the script runs: $(runs)"
fi

echo "3. A save that fails, after a restart"
# From here on nothing but the bookmark gives access to the file.
if [ "$pick" = auto ]; then sign main; fi
launch "$(append lost 5000)" 40 lock || true
chflags nouchg "$file"
contains "the sandbox had forgotten the file" '^HARNESS unaided=denied'
contains "the app reopened the file without a dialog" '^HARNESS reopened='
contains "the app says the save failed" 'was not saved. The file on disk is unchanged'
check "contents are unchanged" "$(cat "$file")" "$text"

echo "4. Save after another restart"
unmark # So that a mark from an earlier save is not counted here.
launch "$(append third)" 40 || true
text+=$'\n# third'
contains "the sandbox had forgotten the file" '^HARNESS unaided=denied'
contains "the app reopened the file without a dialog" '^HARNESS reopened='
contains "the app saved the file" '"message":"Saved"'
check "contents" "$(cat "$file")" "$text"
check "no other attributes were added" "$(attributes)" "$attributes_before"
echo "INFO  quarantine mark: $(quarantine)"
check "the script still runs" "$(runs)" yes
grep '^HARNESS reopened=' "$out" | sed 's/^HARNESS reopened=/INFO  bookmark /'

echo "5. Save As"
if [ "$pick" = auto ]; then sign main grant; else echo "      >>> A save dialog opens. Just press Save."; fi
launch "$(append copy 0 true)" 320 || true
contains "the app saved the copy" '"message":"Saved"'
contains "the app now works on the copy" "\"name\":\"$name.copy\""
check "contents of the copy" "$(cat "$file.copy" 2>&1)" "$text"$'\n# copy'
check "the original is unchanged" "$(cat "$file")" "$text"

echo "6. Both tabs after a restart"
if [ "$pick" = auto ]; then sign main; fi
QUILLRACK_HARNESS_KEEP=1 launch '{"kind":"restored"}' 40 || true
contains "the tab of the copy is back" "\"name\":\"$name.copy\""
contains "with its text" '# copy'
contains "the tab of the first file is back" "\"name\":\"$name\""
check "both files could be read" "$(grep -o '"notice":""' "$out" | wc -l | tr -d ' ')" 2

echo "7. A file with a second name (hard link)"
ln "$file" "$work/link"
launch "$(append linked)" 40 || true
text+=$'\n# linked'
contains "the app saved the file" '"message":"Saved"'
check "contents" "$(cat "$file")" "$text"
check "the other name has the same contents" "$(cat "$work/link")" "$text"
check "permissions" "$(stat -f %Lp "$file")" 750
contains "no backup was left behind" '^HARNESS backups=0$'
rm -f "$work/link"

echo "8. Another program changes the file while it is open"
text+=$'\n# theirs'
launch "$(append mine 5000)" 40 swap || true
text+=$'\n# mine'
contains "the app saved the file" '"message":"Saved"'
check "the file has both changes" "$(cat "$file")" "$text"
launch "$(append again 5000)" 40 delete || true
text+=$'\n# again'
contains "the app saved the deleted file" '"message":"Saved"'
check "the file is back" "$(cat "$file" 2>&1)" "$text"
chmod 750 "$file"

echo "9. A file that is dropped on the window"
if [ "$pick" = dialog ]; then
  first=$file first_name=$name
  file="$work/quillrack-drop-$run.sh"
  name=$(basename "$file")
  printf '%s\n' "$text" >"$file"
  echo "      >>> Finder shows a file in a moment. Drag it onto the text in the Quillrack window: $name"
  (sleep 3 && open -R "$file") &
  launch "$(append_from drop dropped)" 320 || true
  contains "the sandbox did not allow the file before" '^HARNESS before=denied'
  contains "the app saved the file" '"message":"Saved"'
  check "contents" "$(cat "$file")" "$text"$'\n# dropped'
  # Now only the list of recent files knows about it.
  launch "$(append_from recent recent)" 40 || true
  contains "the sandbox had forgotten the file" '^HARNESS before=denied'
  contains "the app saved it again after a restart, as a recent file" '"message":"Saved"'
  check "contents" "$(cat "$file")" "$text"$'\n# dropped\n# recent'
  file=$first name=$first_name
else
  echo "INFO  not tested, because nobody is there to drop a file"
fi

echo "10. For information"
buddy 'Set :CFBundleVersion 9.9.9' "$copy/Contents/Info.plist"
sign main
launch "$(append rebuilt)" 30 || true
if saved; then
  text+=$'\n# rebuilt'
  echo "INFO  the bookmark survives a rebuild with an ad-hoc signature: yes"
  check "the script still runs after saving a marked file" "$(runs)" yes
else
  echo "INFO  the bookmark survives a rebuild with an ad-hoc signature: no"
fi

chflags uchg "$file"
launch "$(append locked)" 30 || true
chflags nouchg "$file"
if grep -q '^HARNESS reopened=' "$out"; then echo "INFO  a file that is already locked reopens: yes"; else echo "INFO  a file that is already locked reopens: no"; fi

# Saving a downloaded file must not remove the mark that makes macOS check it.
mark='0081;00000000;Safari;'
xattr -w com.apple.quarantine "$mark" "$file"
launch "$(append downloaded)" 30 || true
if saved; then text+=$'\n# downloaded'; fi
echo "INFO  a downloaded file, saved: $(saved && echo yes || echo no), mark before: $mark, after: $(quarantine)"
check "contents" "$(cat "$file")" "$text"

# Last, so a slow first launch cannot be mistaken for a missing entitlement.
sign no-network && launch "$startup" 30 && echo "INFO  the window draws without the network entitlement: yes" || echo "INFO  the window draws without the network entitlement: no"

echo
if [ "$failed" -eq 0 ]; then echo "RESULT: passed"; else echo "RESULT: FAILED"; fi
exit "$failed"
