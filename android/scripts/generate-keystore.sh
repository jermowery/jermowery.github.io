#!/usr/bin/env bash
set -euo pipefail

KEYSTORE_FILE="${1:-$HOME/.android/keyrings/mowery-recipes-upload.jks}"
KEY_ALIAS="${2:-recipes}"

if ! command -v keytool >/dev/null 2>&1; then
  echo "Error: keytool not found. Add your JDK bin/ directory to PATH." >&2
  exit 1
fi

if [[ -e "$KEYSTORE_FILE" ]]; then
  echo "Error: $KEYSTORE_FILE already exists. Remove it or pass a different filename." >&2
  exit 1
fi

mkdir -p "$(dirname "$KEYSTORE_FILE")"
chmod 700 "$(dirname "$KEYSTORE_FILE")"

echo "Generating 4096-bit RSA upload keystore at: $KEYSTORE_FILE (alias: $KEY_ALIAS)"
keytool -genkeypair -v \
  -keystore "$KEYSTORE_FILE" \
  -alias "$KEY_ALIAS" \
  -keyalg RSA \
  -keysize 4096 \
  -validity 10000

echo ""
echo "Done! Next, add the signing secrets to GitHub Actions (keep $KEYSTORE_FILE backed up safely offline and NEVER commit it):"
echo "  base64 -w0 \"$KEYSTORE_FILE\" | gh secret set KEYSTORE_BASE64 -R jermowery/jermowery.github.io"
echo "  printf '%s' \"$KEY_ALIAS\" | gh secret set KEY_ALIAS -R jermowery/jermowery.github.io"
echo "  gh secret set KEYSTORE_PASSWORD -R jermowery/jermowery.github.io"
echo "  gh secret set KEY_PASSWORD -R jermowery/jermowery.github.io"
