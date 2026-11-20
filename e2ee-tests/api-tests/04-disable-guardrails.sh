#!/usr/bin/env bash
# Smoke: server guardrails around DELETE /api/vault (Disable encryption).
# Precondition: script 03 has run (vault "done", envelope note enc.md exists).
# Ends with the vault removed and the server in "no vault" state.
. "$(dirname "$0")/lib.sh"
echo "== 04 disable guardrails =="

req GET /api/vault; REV=$(rev_of)

req DELETE "/api/vault?rev=$REV"
expect_status "delete a normal done vault -> 409" 409
expect_body_contains "reason not-disabling" "not-disabling"

req DELETE "/api/vault?rev=abc"
expect_status "non-numeric rev -> 400" 400

# Move to running + decrypting.
req PUT /api/vault "{\"vault\":$(vault_json running ',"direction":"decrypting"'),\"expectedRev\":$REV}"
expect_status "enter decrypting state -> 200" 200

req GET /api/vault; REV=$(rev_of)

req DELETE "/api/vault?rev=$((REV - 1))"
expect_status "stale rev -> 409" 409
expect_body_contains "reason vault-conflict" "vault-conflict"

req DELETE "/api/vault?rev=$REV"
expect_status "envelope still present -> 409" 409
expect_body_contains "reason vault-not-empty" "vault-not-empty"

# Plaintext is accepted again while decrypting; write it back over the envelope.
req PUT /api/files '{"path":"enc.md","content":"decrypted again"}'
expect_status "plaintext PUT while decrypting -> 200" 200

req DELETE "/api/vault?rev=$REV"
expect_status "clean vault delete -> 200" 200

req GET /api/vault
expect_status "vault gone -> 404" 404

req DELETE "/api/vault?rev=1"
expect_status "delete with no vault -> 404" 404

# With no vault, an envelope write is refused (stale second device).
req POST /api/files "{\"path\":\"orphan.md\",\"content\":\"---\\ntnk: 1\\nid: x\\n---\\nQQ\"}"
expect_status "envelope with no vault -> 409" 409
expect_body_contains "reason no-vault" "no-vault"

finish
