#!/usr/bin/env bash
# Moves Keep from the public template key to its own private key, without
# making anyone on Android 9 or newer reinstall.
#
# usage: sign-release.sh <built.apk> <old debug.keystore> <new keystore> <out.apk>
# env:   KEEP_KEYSTORE_PASSWORD, KEEP_KEY_ALIAS
#
# The APK carries proof, signed by the old key, that the new key replaces it.
# Android 9+ checks that proof and from then on accepts only the new key.
# Android 7 and 8 don't understand it and keep checking the old key.
set -euo pipefail
in=$1 old=$2 new=$3 out=$4
: "${KEEP_KEYSTORE_PASSWORD:?not set}" "${KEEP_KEY_ALIAS:?not set}"
apksigner=$(command -v apksigner || ls "${ANDROID_HOME:?}"/build-tools/*/apksigner | sort -V | tail -1)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT

"$apksigner" rotate --out "$work/lineage" \
  --old-signer --ks "$old" --ks-key-alias androiddebugkey --ks-pass pass:android \
  --new-signer --ks "$new" --ks-key-alias "$KEEP_KEY_ALIAS" --ks-pass env:KEEP_KEYSTORE_PASSWORD

"$apksigner" sign --out "$out" --lineage "$work/lineage" --rotation-min-sdk-version 28 \
  --ks "$old" --ks-key-alias androiddebugkey --ks-pass pass:android \
  --next-signer --ks "$new" --ks-key-alias "$KEEP_KEY_ALIAS" --ks-pass env:KEEP_KEYSTORE_PASSWORD \
  "$in"

fingerprint() { keytool -exportcert -keystore "$1" -alias "$2" -storepass "$3" 2>/dev/null | sha256sum | cut -d' ' -f1; }
want_new=$(fingerprint "$new" "$KEEP_KEY_ALIAS" "$KEEP_KEYSTORE_PASSWORD")
want_old=$(fingerprint "$old" androiddebugkey android)
modern=$("$apksigner" verify --print-certs --min-sdk-version 28 "$out")
legacy=$("$apksigner" verify --print-certs --min-sdk-version 24 --max-sdk-version 27 "$out")
grep -q "$want_new" <<<"$modern" || { echo "Android 9+ would not see the new key"; echo "$modern"; exit 1; }
grep -q "$want_old" <<<"$legacy" || { echo "Android 7-8 would not accept this as an update"; echo "$legacy"; exit 1; }
echo "Signed. Android 9+ sees $want_new"
