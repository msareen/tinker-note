#!/usr/bin/env bash
# Runs the smoke scripts in order. They are CUMULATIVE: 02 -> 03 -> 04 depend on
# the state the previous one leaves. Start a fresh throwaway server first:
#
#   rm -rf /tmp/e2ee-test-vault && mkdir -p /tmp/e2ee-test-vault
#   env ORGANIZER_DIR=/tmp/e2ee-test-vault NEXTAUTH_URL=http://localhost:3097 \
#       NEXTAUTH_SECRET=test-secret-test-secret-test-secret bun run dev --port 3097
#
# Then (from the repo root):
#   ORGANIZER_DIR=/tmp/e2ee-test-vault bash e2ee-tests/api-tests/run-all.sh
cd "$(dirname "$0")" || exit 1
rc=0
export COOKIE_JAR="${TMPDIR:-/tmp}/e2ee-cookies.txt"
(cd ../.. && BASE="${BASE:-http://localhost:3097}" bun run e2ee-tests/api-tests/session.ts "$COOKIE_JAR") || exit 1
for f in 01-version.sh 02-vault-crud.sh 03-enrollment-guardrails.sh 04-disable-guardrails.sh 05-auth-decoys.sh; do
  bash "./$f" || rc=1
  echo
done
exit $rc
