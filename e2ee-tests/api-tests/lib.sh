#!/usr/bin/env bash
# Shared helpers. Source this from each test file:  . "$(dirname "$0")/lib.sh"
#
# Target a THROWAWAY server only. AUTH_DISABLED no longer exists, so start it
# with real auth config and sign in first (run-all.sh does this for you):
#   env ORGANIZER_DIR=/tmp/e2ee-test-vault NEXTAUTH_URL=http://localhost:3097 #       NEXTAUTH_SECRET=test-secret-test-secret-test-secret bun run dev --port 3097
# Set COOKIE_JAR to a curl cookie file (created by session.ts).
BASE="${BASE:-http://localhost:3097}"
COOKIE_JAR="${COOKIE_JAR:-}"
CURL_AUTH=()
[ -n "$COOKIE_JAR" ] && CURL_AUTH=(-b "$COOKIE_JAR")
PASS=0
FAIL=0
BODY_FILE="$(mktemp)"
trap 'rm -f "$BODY_FILE"' EXIT

# req METHOD PATH [JSON_BODY]  -> sets $STATUS and $BODY
req() {
  local method="$1" path="$2" data="${3:-}"
  if [ -n "$data" ]; then
    STATUS=$(curl -s "${CURL_AUTH[@]}" -o "$BODY_FILE" -w '%{http_code}' -X "$method" "$BASE$path" \
      -H 'Content-Type: application/json' --data "$data")
  else
    STATUS=$(curl -s "${CURL_AUTH[@]}" -o "$BODY_FILE" -w '%{http_code}' -X "$method" "$BASE$path")
  fi
  BODY="$(cat "$BODY_FILE")"
}

# expect_status "label" CODE
expect_status() {
  if [ "$STATUS" = "$2" ]; then ok "$1"; else bad "$1 (expected $2, got $STATUS) body: ${BODY:0:200}"; fi
}

# expect_body_contains "label" "substring"
expect_body_contains() {
  if printf '%s' "$BODY" | grep -qF -- "$2"; then ok "$1"; else bad "$1 (body missing '$2') body: ${BODY:0:200}"; fi
}

ok()  { PASS=$((PASS + 1)); echo "  PASS  $1"; }
bad() { FAIL=$((FAIL + 1)); echo "  FAIL  $1"; }

# Pull the numeric "rev" out of a vault JSON body (no jq dependency).
rev_of() { printf '%s' "$BODY" | grep -o '"rev":[0-9]*' | head -1 | cut -d: -f2; }

# A structurally valid vault with placeholder (non-functional) key material.
# $1 = enrollment state (running|done), $2 = optional ',"direction":"decrypting"'
vault_json() {
  local state="${1:-running}" extra="${2:-}"
  cat <<JSON
{"version":1,"gen":1,"kekSource":"separate-password",
 "kdf":{"alg":"argon2id","m":8,"t":1,"p":1,"salt":"c21va2Utc2FsdC0xMjM0NQ"},
 "enrollment":{"state":"$state"$extra},
 "wraps":{"password":{"alg":"AES-KW","ct":"ZmFrZS1jdC1mb3Itc21va2UtdGVzdA"},"devices":{}},
 "identity":{"x25519Pub":"ZmFrZS1wdWI","wrappedPriv":{"iv":"ZmFrZS1pdg","ct":"ZmFrZS1wcml2"}}}
JSON
}


finish() {
  echo
  echo "$PASS passed, $FAIL failed"
  [ "$FAIL" -eq 0 ]
}
