#!/usr/bin/env bash
# Smoke: unauthenticated auth endpoints must not reveal whether an account exists.
# These routes are public (no session needed).
. "$(dirname "$0")/lib.sh"
echo "== 05 auth decoys =="

req POST /api/auth/salt '{"email":"nobody-1@example.com"}'
expect_status "salt for unknown email -> 200 (decoy)" 200
A="$BODY"
expect_body_contains "salt response has kdf salt" '"salt"'

req POST /api/auth/salt '{"email":"nobody-1@example.com"}'
if [ "$BODY" = "$A" ]; then ok "decoy salt is deterministic"; else bad "decoy salt changed between calls"; fi

req POST /api/auth/salt '{"email":"nobody-2@example.com"}'
if [ "$BODY" != "$A" ]; then ok "different emails get different decoys"; else bad "decoys identical across emails"; fi

req POST /api/auth/recover/challenge '{"email":"nobody-1@example.com"}'
expect_status "recover challenge for unknown email -> 200 (decoy)" 200
for f in challengeId expiresAt ephPub recoveryCt; do
  expect_body_contains "challenge has $f" "\"$f\""
done

# A forged proof must never be accepted.
req POST /api/auth/recover '{"email":"nobody-1@example.com","challengeId":"x","expiresAt":1,"proof":"AAAA","authProofNew":"AAAA","kdf":{"alg":"argon2id","m":8,"t":1,"p":1,"salt":"AAAA"},"passwordWrap":{"alg":"AES-KW","ct":"AAAA"},"expectedRev":1}'
case "$STATUS" in
  400|401|403|429) ok "forged recover proof rejected ($STATUS)" ;;
  *) bad "forged recover proof returned $STATUS" ;;
esac

finish
