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
file="$work/quillrack-check-$run.txt"
name=$(basename "$file")
trap 'chflags nouchg "$file" 2>/dev/null; rm -rf "$work"' EXIT

failed=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; failed=1; }
check() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1"; echo "      expected: $3"; echo "      got:      $2"; fi; }
contains() { if grep -q -- "$2" "$out"; then pass "$1"; else fail "$1"; sed 's/^/      /' "$out"; fi; }
buddy() { /usr/libexec/PlistBuddy -c "$1" "$2"; }

# Signs a copy of the app. Each variant has its own identifier, because an ad-hoc signature
# cannot share the container of another build.
sign() {
  local variant=$1 plist="$work/$1.plist"
  copy="$work/$variant.app"
  id="dev.quillrack.editor.harness.$variant"
  if [ ! -d "$copy" ]; then ditto "$app" "$copy"; fi
  cp "$root/src-tauri/Entitlements.sandbox.plist" "$plist"
  if [ "$variant" = no-network ]; then buddy 'Delete :com.apple.security.network.client' "$plist"; fi
  if [ "$pick" = auto ]; then
    local key=':com.apple.security.temporary-exception.files.absolute-path.read-write'
    buddy "Add $key array" "$plist"
    buddy "Add $key:0 string $file" "$plist"
  fi
  buddy "Set :CFBundleIdentifier $id" "$copy/Contents/Info.plist"
  codesign --force --sign - --options runtime --entitlements "$plist" "$copy" 2>/dev/null &&
    codesign --verify --strict "$copy"
}

# Starts the app, waits for its report, and quits it. Output goes to a file that this shell opened.
launch() {
  local scenario=$1 seconds=$2 pid
  out="$work/output.txt"
  QUILLRACK_HARNESS_SCENARIO="$scenario" QUILLRACK_HARNESS_ONLY="$file" QUILLRACK_HARNESS_PICK="$pick" \
    QUILLRACK_HARNESS_FORBIDDEN="$root/package.json" "$copy/Contents/MacOS/quillrack-harness" >"$out" 2>&1 &
  pid=$!
  for _ in $(seq 1 $((seconds * 2))); do
    if grep -q '^HARNESS report=' "$out" || ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 0.5
  done
  kill "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null
  grep -q '^HARNESS report=' "$out"
}

append() { printf '{"kind":"append","files":["%s"],"line":"%s"}' "$name" "$1"; }
acl() { ls -le "$file" | tail -n +2; }
startup='{"kind":"startup","files":[]}'

echo "Quillrack sandbox check, $(date '+%Y-%m-%d %H:%M')"
echo "macOS $(sw_vers -productVersion) ($(sw_vers -buildVersion)), $(uname -m), file chosen by: $pick"
echo
printf 'first line\n' >"$file"
chmod 640 "$file"
chmod +a 'everyone allow read' "$file"
xattr -w com.example.note kept "$file"
acl_before=$(acl)
attributes_before=$(xattr "$file" | sort | tr '\n' ' ')

echo "1. The sandbox is on"
sign main && pass "signed" || fail "signed"
launch "$startup" 30 && pass "the window draws" || { fail "the window draws"; sed 's/^/      /' "$out"; exit 1; }
contains "the app is in its own container" "^HARNESS sandbox=$id\$"
contains "a file nobody picked cannot be read" '^HARNESS forbidden=denied'

echo "2. Open and save"
if [ "$pick" = dialog ]; then
  echo "      >>> Pick this file in the dialog: $file"
fi
launch "$(append second)" 320 || true
contains "the app saved the file" '"message":"Saved"'
contains "the app remembered the file" '^HARNESS remembered=yes'
contains "a file beside it cannot be created" '^HARNESS sibling=denied'
check "contents" "$(cat "$file")" "$(printf 'first line\nsecond')"
check "permissions" "$(stat -f %Lp "$file")" 640
check "access control list" "$(acl)" "$acl_before"
check "extended attribute" "$(xattr -p com.example.note "$file" 2>&1)" kept
echo "INFO  attributes before: $attributes_before"
echo "INFO  attributes after:  $(xattr "$file" | sort | tr '\n' ' ')"

echo "3. A save that fails, after a restart"
chflags uchg "$file"
launch "$(append lost)" 40 || true
chflags nouchg "$file"
contains "the app reopened the file without a dialog" '^HARNESS reopened='
contains "the app says the save failed" 'was not saved. The file on disk is unchanged'
check "contents are unchanged" "$(cat "$file")" "$(printf 'first line\nsecond')"

echo "4. Save after another restart"
launch "$(append third)" 40 || true
contains "the app reopened the file without a dialog" '^HARNESS reopened='
contains "the app saved the file" '"message":"Saved"'
check "contents" "$(cat "$file")" "$(printf 'first line\nsecond\nthird')"
grep '^HARNESS reopened=' "$out" | sed 's/^HARNESS reopened=/INFO  bookmark /'

echo "5. Does the bookmark survive a rebuild with an ad-hoc signature?"
buddy 'Set :CFBundleVersion 9.9.9' "$copy/Contents/Info.plist"
sign main
launch "$(append fourth)" 30 || true
if grep -q '"message":"Saved"' "$out"; then echo "INFO  yes"; else echo "INFO  no"; grep '^HARNESS' "$out" | sed 's/^/      /'; fi

# After the others, so a slow first launch cannot be mistaken for a missing entitlement.
echo "6. Does the web view need the network entitlement?"
sign no-network && launch "$startup" 30 && echo "INFO  the window draws without it" || echo "INFO  the window does not draw without it"

echo
if [ "$failed" -eq 0 ]; then echo "RESULT: passed"; else echo "RESULT: FAILED"; fi
exit "$failed"
