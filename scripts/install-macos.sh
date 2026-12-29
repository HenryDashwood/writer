#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Keep incremental compilation local to developer installs.
target=src-tauri/target/build.noindex
CARGO_TARGET_DIR="$PWD/$target" CARGO_INCREMENTAL=1 bun run tauri build --bundles app
bundle="$target/release/bundle/macos/Writer.app"
apps="${WRITER_INSTALL_DIR:-/Applications}"
destination="$apps/Writer.app"
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

if [[ ! -x "$bundle/Contents/MacOS/Writer" || -L "$destination" ||
      ( -e "$destination" && ! -x "$destination/Contents/MacOS/Writer" ) ]]; then
  echo "Unexpected Writer bundle or symlinked destination. Installation cancelled." >&2
  exit 1
fi

# Stage on the destination volume so both final moves are simple renames.
stage=$(mktemp -d "$apps/.writer-install.XXXXXX")
cleanup() {
  if [[ -e "$stage/previous" && ! -e "$destination" ]]; then
    mv "$stage/previous" "$destination" || echo "Previous app retained in $stage" >&2
  fi
  rmdir "$stage" 2>/dev/null || true
}
trap cleanup EXIT
mv "$bundle" "$stage/new"
if [[ -e "$destination" ]]; then
  mv "$destination" "$stage/previous"
fi
mv "$stage/new" "$destination"
rm -rf "$stage/previous"

if [[ "$apps" == /Applications ]]; then
  "$lsregister" -u "$PWD/$bundle" 2>/dev/null || true
  "$lsregister" -f "$destination" 2>/dev/null || true
fi
echo "Installed $destination. If Writer is running, quit and reopen it to use this build."
