#!/bin/bash
set -euo pipefail

# Tauri removes its temporary signing keychain after bundling the app.
# Only re-import the Developer ID for the short final codesign operation.
test "${GITHUB_ACTIONS:-}" = true
dmg=${1:?Expected a disk image}
umask 077
work=$(mktemp -d "$RUNNER_TEMP/writer-sign.XXXXXXXX")
keychain="$work/signing.keychain-db"
# codesign and the timestamp service both use the user search list. Keep the
# runner's original keychains available for the intermediate certificates.
original=()
while IFS= read -r path; do
  original+=("$path")
done < <(security list-keychains -d user | sed -E 's/^ *"//;s/"$//')
cleanup() {
  security list-keychains -d user -s "${original[@]}" || true
  security delete-keychain "$keychain" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

password=$(openssl rand -hex 32)
security create-keychain -p "$password" "$keychain"
security list-keychains -d user -s "$keychain" "${original[@]}"
security unlock-keychain -p "$password" "$keychain"
printf '%s' "$APPLE_CERTIFICATE" | base64 -D > "$work/cert.p12"
# security import rejects some OpenSSL-generated PKCS#12 containers even
# with the right password. Repackage using macOS LibreSSL. Both temporary
# files are encrypted with the random password and removed on exit.
openssl pkcs12 -in "$work/cert.p12" -passin env:APPLE_CERTIFICATE_PASSWORD -aes256 -passout fd:3 -out "$work/identity.pem" 3<<< "$password"
/usr/bin/openssl pkcs12 -export -descert -in "$work/identity.pem" -passin fd:3 -passout fd:4 -out "$work/import.p12" 3<<< "$password" 4<<< "$password"
security import "$work/import.p12" -k "$keychain" -P "$password" -T /usr/bin/codesign
echo "Granting codesign access to the imported key"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
echo "Checking Developer ID identity"
identity=$(security find-identity -v -p codesigning "$keychain" | awk '/"Developer ID Application:/ {print $2}')
[[ "$identity" =~ ^[A-Fa-f0-9]{40}$ ]] || { echo 'Expected one Developer ID Application identity.' >&2; exit 1; }
echo "Signing the disk image"
codesign --sign "$identity" --timestamp "$dmg"
