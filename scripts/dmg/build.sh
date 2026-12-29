#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."

bundle=${1:-src-tauri/target/build.noindex/release/bundle}
app="$bundle/macos/Writer.app"
test -x "$app/Contents/MacOS/Writer"
mkdir -p "$bundle/dmg"
work=$(mktemp -d "$bundle/dmg/.writer.XXXXXXXX")
trap 'rm -rf "$work"' EXIT

# Use an isolated environment so local packages cannot change the Finder layout.
"${PYTHON:-python3}" -m venv "$work/env"
python="$work/env/bin/python"
"$python" -m pip install --quiet --disable-pip-version-check --require-hashes \
  --only-binary=:all: -r scripts/dmg/requirements.txt
swift scripts/dmg/background.swift "$work/background.tiff"
"$python" scripts/dmg/package.py "$app" "$work/background.tiff" "$work/Writer.dmg"
mv "$work/Writer.dmg" "$bundle/dmg/Writer.dmg"
echo "Installer: $bundle/dmg/Writer.dmg"
