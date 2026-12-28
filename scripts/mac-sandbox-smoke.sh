#!/usr/bin/env bash
# Launches the sandboxed harness app and checks that it draws its window and cannot read other files.
# Tries it with and without the network entitlement. Only the first must pass.
# Usage: bash scripts/mac-sandbox-smoke.sh path/to/Quillrack.app
set -euo pipefail

app=${1:?Give the path to the harness .app}
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

try() {
  local variant=$1 copy="$work/$1.app" plist="$work/$1.plist" out="$work/$1.txt" pid status=1
  ditto "$app" "$copy"
  cp "$root/src-tauri/Entitlements.sandbox.plist" "$plist"
  if [ "$variant" = without-network ]; then
    /usr/libexec/PlistBuddy -c 'Delete :com.apple.security.network.client' "$plist"
  fi
  # Each variant gets its own identifier. An ad-hoc signature cannot share another build's container.
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier dev.quillrack.editor.harness.$variant" "$copy/Contents/Info.plist"
  codesign --force --sign - --options runtime --entitlements "$plist" "$copy"
  codesign --verify --strict "$copy"

  # The sandbox applies however the app is started. Output goes to a file that this shell opened.
  QUILLRACK_HARNESS_SCENARIO='{"kind":"startup","files":[]}' QUILLRACK_HARNESS_FORBIDDEN="$root/package.json" \
    "$copy/Contents/MacOS/quillrack-harness" >"$out" 2>&1 &
  pid=$!
  for _ in $(seq 1 60); do
    if grep -q '^HARNESS report=' "$out"; then status=0; break; fi
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 0.5
  done
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true

  echo "== $variant"
  cat "$out"
  if [ "$status" -ne 0 ]; then echo "The window did not report in."; return 1; fi
  if ! grep -q "^HARNESS sandbox=dev.quillrack.editor.harness.$variant\$" "$out"; then echo "The sandbox is not on."; return 1; fi
  if ! grep -q '^HARNESS forbidden=denied' "$out"; then echo "The app could read a file nobody picked."; return 1; fi
  echo "Drew its window inside the sandbox."
}

if try without-network; then echo "RESULT: works without network.client"; else echo "RESULT: does not work without network.client"; fi
if try with-network; then echo "RESULT: works with network.client"; else echo "RESULT: FAILED with network.client"; exit 1; fi
