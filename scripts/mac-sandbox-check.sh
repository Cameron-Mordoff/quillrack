#!/usr/bin/env bash
# Proves that the app can open, save and reopen a file inside the macOS App Sandbox.
#
#   npm run mac:sandbox             You pick the test file in the real open dialog.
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

# Usage: sign <variant> [grant|executable]
# Signs a copy of the app. The variants have their own identifiers, so they do not share a container.
#   grant       lets the app use the test file without a dialog. For the first launch in CI only.
#   executable  adds the entitlement for writing executable files.
sign() {
  local variant=$1 extra=${2:-} plist="$work/$1.plist"
  copy="$work/$variant.app"
  id="dev.quillrack.editor.harness.$variant"
  if [ ! -d "$copy" ]; then ditto "$app" "$copy"; fi
  cp "$root/src-tauri/Entitlements.sandbox.plist" "$plist"
  if [ "$variant" = no-network ]; then buddy 'Delete :com.apple.security.network.client' "$plist"; fi
  if [ "$extra" = executable ]; then buddy 'Add :com.apple.security.files.user-selected.executable bool true' "$plist"; fi
  if [ "$extra" = grant ]; then
    local key=':com.apple.security.temporary-exception.files.absolute-path.read-write'
    buddy "Add $key array" "$plist"
    buddy "Add $key:0 string $file" "$plist"
  fi
  buddy "Set :CFBundleIdentifier $id" "$copy/Contents/Info.plist"
  codesign --force --sign - --options runtime --entitlements "$plist" "$copy" 2>/dev/null &&
    codesign --verify --strict "$copy"
}

# Usage: launch <scenario> <seconds> [lock]
# Starts the app, waits for its report, and quits it. Output goes to a file that this shell opened.
# With `lock`, the file is locked as soon as the app has reopened it.
launch() {
  local scenario=$1 seconds=$2 lock=${3:-} pid
  out="$work/output.txt"
  QUILLRACK_HARNESS_SCENARIO="$scenario" QUILLRACK_HARNESS_ONLY="$file" QUILLRACK_HARNESS_PICK="$pick" \
    QUILLRACK_HARNESS_FORBIDDEN="$root/package.json" "$copy/Contents/MacOS/quillrack-harness" >"$out" 2>&1 &
  pid=$!
  for _ in $(seq 1 $((seconds * 2))); do
    if [ -n "$lock" ] && grep -q '^HARNESS reopened=' "$out"; then chflags uchg "$file"; lock=; fi
    if grep -q '^HARNESS report=' "$out" || ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 0.5
  done
  kill "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null
  grep -q '^HARNESS report=' "$out"
}

# Usage: append <word> [pause in ms]
append() { printf '{"kind":"append","files":["%s"],"line":"# %s","pause":%s}' "$name" "$1" "${2:-0}"; }
saved() { grep -q '"message":"Saved"' "$out"; }
attributes() { xattr "$file" | sort | tr '\n' ' '; }
runs() { local message; if message=$("$file" 2>&1); then echo yes; else echo "no: $message"; fi; }
acl() { ls -le "$file" | tail -n +2; }
startup='{"kind":"startup","files":[]}'

echo "Quillrack sandbox check, $(date '+%Y-%m-%d %H:%M')"
echo "macOS $(sw_vers -productVersion) ($(sw_vers -buildVersion)), $(uname -m), file chosen by: $pick"
echo
# A shell script, because the sandbox marks saved files in a way that can stop them from running.
text=$'#!/bin/sh\nexit 0'
printf '%s\n' "$text" >"$file"
chmod 750 "$file"
chmod +a 'everyone allow read' "$file"
xattr -w com.example.note kept "$file"
acl_before=$(acl)
echo "INFO  Gatekeeper: $(spctl --status 2>&1)"
echo "INFO  attributes: $(attributes)"
echo "INFO  the script runs: $(runs)"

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
echo "INFO  attributes: $(attributes)"
echo "INFO  the script runs: $(runs)"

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
launch "$(append third)" 40 || true
text+=$'\n# third'
contains "the sandbox had forgotten the file" '^HARNESS unaided=denied'
contains "the app reopened the file without a dialog" '^HARNESS reopened='
contains "the app saved the file" '"message":"Saved"'
check "contents" "$(cat "$file")" "$text"
grep '^HARNESS reopened=' "$out" | sed 's/^HARNESS reopened=/INFO  bookmark /'

echo "5. For information"
buddy 'Set :CFBundleVersion 9.9.9' "$copy/Contents/Info.plist"
sign main
launch "$(append rebuilt)" 30 || true
if saved; then text+=$'\n# rebuilt'; echo "INFO  the bookmark survives a rebuild with an ad-hoc signature: yes"; else echo "INFO  the bookmark survives a rebuild with an ad-hoc signature: no"; fi

chflags uchg "$file"
launch "$(append locked)" 30 || true
chflags nouchg "$file"
if grep -q '^HARNESS reopened=' "$out"; then echo "INFO  a file that is already locked reopens: yes"; else echo "INFO  a file that is already locked reopens: no"; fi

xattr -d com.apple.quarantine "$file" 2>/dev/null
sign main executable
launch "$(append executable)" 30 || true
if saved; then text+=$'\n# executable'; fi
echo "INFO  with the executable entitlement, saved: $(saved && echo yes || echo no), attributes: $(attributes)"
echo "INFO  the script runs: $(runs)"
check "contents" "$(cat "$file")" "$text"

# Last, so a slow first launch cannot be mistaken for a missing entitlement.
sign no-network && launch "$startup" 30 && echo "INFO  the window draws without the network entitlement: yes" || echo "INFO  the window draws without the network entitlement: no"

echo
if [ "$failed" -eq 0 ]; then echo "RESULT: passed"; else echo "RESULT: FAILED"; fi
exit "$failed"
