#!/usr/bin/env bash
# Makes the key that signs the Android app, once. Run by the maintainer.
#
#   android/make-key.sh        needs keytool (JAVA_HOME, or on the PATH)
#
# Android installs an update only when it is signed with the same key as the
# app on the phone. A lost key can't be made again: everyone would have to
# uninstall first. The key stays out of the repository and off GitHub.
set -euo pipefail
umask 077
dir="${NORSONA_ANDROID_KEYS:-$HOME/.config/norsona}"
key="$dir/android-release.p12"
settings="$dir/android-signing.properties"
keytool="${JAVA_HOME:+$JAVA_HOME/bin/}keytool"

for file in "$key" "$settings"; do
  if [ -e "$file" ]; then echo "$file is there already. Nothing was changed." >&2; exit 1; fi
done
command -v "$keytool" >/dev/null || { echo "keytool was not found: set JAVA_HOME to a JDK." >&2; exit 1; }

mkdir -p "$dir"
password="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
# Through the environment, so the password never shows in the list of processes.
NORSONA_KEY_PASSWORD="$password" "$keytool" -genkeypair -storetype PKCS12 -keystore "$key" -alias norsona \
  -keyalg RSA -keysize 4096 -validity 18250 -dname "CN=Norsona" -storepass:env NORSONA_KEY_PASSWORD
printf 'storeFile=%s\nstorePassword=%s\nkeyAlias=norsona\n' "$key" "$password" > "$settings"

echo
echo "The signing key is ready. Back up both files now, somewhere other than this computer:"
echo "  $key"
echo "  $settings"
echo "The second holds the key's password. Whoever has both can sign apps as you."
