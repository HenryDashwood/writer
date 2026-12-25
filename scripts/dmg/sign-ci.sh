#!/bin/bash
set -euo pipefail

# Tauri removes its temporary signing keychain after bundling the app.
# Only re-import the Developer ID for the short final codesign operation.
test "${GITHUB_ACTIONS:-}" = true
dmg=${1:?Expected a disk image}
umask 077
work=$(mktemp -d "$RUNNER_TEMP/writer-sign.XXXXXXXX")
keychain="$work/signing.keychain-db"
cleanup() {
  security delete-keychain "$keychain" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

password=$(openssl rand -hex 32)
security create-keychain -p "$password" "$keychain"
security unlock-keychain -p "$password" "$keychain"
printf '%s' "$APPLE_CERTIFICATE" | base64 -D > "$work/cert.p12"
security import "$work/cert.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
identity=$(security find-identity -v -p codesigning "$keychain" | awk '/"Developer ID Application:/ {print $2}')
[[ "$identity" =~ ^[A-Fa-f0-9]{40}$ ]] || { echo 'Expected one Developer ID Application identity.' >&2; exit 1; }
codesign --keychain "$keychain" --sign "$identity" --timestamp "$dmg"
