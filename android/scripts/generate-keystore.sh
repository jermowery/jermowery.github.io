#!/usr/bin/env bash
set -euo pipefail

KEYSTORE_FILE="${1:-$HOME/.android/keyrings/mowery-recipes-upload.jks}"
KEY_ALIAS="${2:-recipes}"

if ! command -v keytool >/dev/null 2>&1; then
  echo "Error: keytool not found. Add your JDK bin/ directory to PATH." >&2
  exit 1
fi

if [[ -z "$KEYSTORE_FILE" || "$KEYSTORE_FILE" == -* || "$KEYSTORE_FILE" == *$'\n'* || "$KEYSTORE_FILE" == *$'\r'* ]]; then
  echo "Error: Invalid keystore path." >&2
  exit 1
fi

if [[ ! "$KEY_ALIAS" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "Error: Key alias must contain only letters, digits, '.', '_', or '-'." >&2
  exit 1
fi

if [[ -e "$KEYSTORE_FILE" || -L "$KEYSTORE_FILE" ]]; then
  echo "Error: $KEYSTORE_FILE already exists. Remove it or pass a different filename." >&2
  exit 1
fi

KEYSTORE_DIR="$(dirname -- "$KEYSTORE_FILE")"
mkdir -p -- "$KEYSTORE_DIR"
chmod 700 -- "$KEYSTORE_DIR"

umask 077
echo "Generating 4096-bit RSA upload keystore at: $KEYSTORE_FILE (alias: $KEY_ALIAS)"
keytool -genkeypair -v \
  -keystore "$KEYSTORE_FILE" \
  -alias "$KEY_ALIAS" \
  -keyalg RSA \
  -keysize 4096 \
  -validity 10000
chmod 600 -- "$KEYSTORE_FILE"

echo ""
echo "Done! Next, add the signing secrets to GitHub Actions (keep $KEYSTORE_FILE backed up safely offline and NEVER commit it):"
printf '  base64 -w0 %q | gh secret set KEYSTORE_BASE64 -R jermowery/jermowery.github.io\n' "$KEYSTORE_FILE"
printf "  printf '%%s' %q | gh secret set KEY_ALIAS -R jermowery/jermowery.github.io\n" "$KEY_ALIAS"
echo "  gh secret set KEYSTORE_PASSWORD -R jermowery/jermowery.github.io"
echo "  gh secret set KEY_PASSWORD -R jermowery/jermowery.github.io"
