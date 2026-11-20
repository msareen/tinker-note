#!/usr/bin/env bash
# Smoke: server guardrails around enrollment.
# Precondition: script 02 has run (vault at rev 1, state "running").
# Leaves: vault state "done" (rev 2) and one envelope note "enc.md".
. "$(dirname "$0")/lib.sh"
echo "== 03 enrollment guardrails =="

# Plaintext is accepted while enrollment is running.
req POST /api/files '{"path":"plain-smoke.md","content":"hello plaintext"}'
expect_status "plaintext POST while running -> 200" 200

# Cannot mark "done" while a plaintext note remains.
req GET /api/vault; REV=$(rev_of)
req PUT /api/vault "{\"vault\":$(vault_json done),\"expectedRev\":$REV}"
expect_status "done with plaintext remaining -> 409" 409
expect_body_contains "reason enrollment-incomplete" "enrollment-incomplete"

# "Convert" the note: delete plaintext, write an envelope.
req DELETE '/api/files?path=plain-smoke.md'
expect_status "delete plaintext note" 200

# Deleting moves the note to the recycle bin, where it is still plaintext.
req DELETE '/api/recycle?all=1'
expect_status "purge recycle bin" 200

req POST /api/files '{"path":"enc.md","content":"---\ntnk: 1\nid: smoke-1\n---\nQUJDRA"}'
expect_status "envelope POST -> 200" 200

req GET /api/vault; REV=$(rev_of)
req PUT /api/vault "{\"vault\":$(vault_json done),\"expectedRev\":$REV}"
expect_status "mark done once clean -> 200" 200

# Once done, plaintext is refused.
req POST /api/files '{"path":"late.md","content":"nope"}'
expect_status "plaintext POST after done -> 409" 409
expect_body_contains "reason vault-encrypted" "vault-encrypted"

req PUT /api/files '{"path":"enc.md","content":"plain overwrite"}'
expect_status "plaintext PUT after done -> 409" 409

# Search is disabled for encrypted vaults.
req GET '/api/search?q=hello'
expect_status "search -> 409" 409
expect_body_contains "reason vault-encrypted" "vault-encrypted"

finish
