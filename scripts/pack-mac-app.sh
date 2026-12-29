#!/bin/bash
# Checks the universal Mac app, starts it once and packs it into a zip file for a release.
#   npm run tauri build -- --target universal-apple-darwin --bundles app
#   bash scripts/pack-mac-app.sh
set -euo pipefail
cd "$(dirname "$0")/.."

app=src-tauri/target/universal-apple-darwin/release/bundle/macos/Quillrack.app
version=$(node -p "require('./package.json').version")
zip=Quillrack_${version}_universal.zip

lipo "$app/Contents/MacOS/quillrack" -verify_arch arm64 x86_64
echo "OK: runs on Apple Silicon and Intel"

"$app/Contents/MacOS/quillrack" &
pid=$!
sleep 10
kill -0 "$pid" || { echo "FAILED: the app ended by itself"; exit 1; }
kill "$pid"
wait "$pid" 2>/dev/null || true
echo "OK: starts"

rm -f "$zip"
ditto -c -k --keepParent "$app" "$zip"
# Checks the copy that people get, not the original.
unpacked=$(mktemp -d)
trap 'rm -rf "$unpacked"' EXIT
ditto -x -k "$zip" "$unpacked"
codesign --verify --deep --strict --verbose=2 "$unpacked/Quillrack.app"
echo "OK: $zip, $(du -h "$zip" | cut -f1)"
