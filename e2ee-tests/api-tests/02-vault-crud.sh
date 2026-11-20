#!/usr/bin/env bash
# Smoke: .vault.json create / read / validation / compare-and-swap.
# Precondition: FRESH server directory (no vault yet). Leaves a vault at rev 1,
# enrollment "running" for the next scripts.
. "$(dirname "$0")/lib.sh"
echo "== 02 vault crud =="

req GET /api/vault
expect_status "no vault yet -> 404" 404

req PUT /api/vault '{}'
expect_status "empty body -> 400" 400

req PUT /api/vault "{\"vault\":$(vault_json running),\"expectedRev\":-1}"
expect_status "negative expectedRev -> 400" 400

BAD=$(vault_json running | sed 's/"kekSource":"separate-password"/"kekSource":"other"/')
req PUT /api/vault "{\"vault\":$BAD,\"expectedRev\":0}"
expect_status "bad kekSource -> 400" 400

req PUT /api/vault "{\"vault\":$(vault_json running),\"expectedRev\":0}"
expect_status "create with expectedRev 0 -> 200" 200

req GET /api/vault
expect_status "GET after create -> 200" 200
expect_body_contains "rev is 1" '"rev":1'

req PUT /api/vault "{\"vault\":$(vault_json running),\"expectedRev\":0}"
expect_status "create again (stale rev) -> 409" 409
expect_body_contains "conflict carries current vault" '"vault-conflict"'

req GET /api/vault/scan
expect_status "scan -> 200" 200
expect_body_contains "scan has plaintextNotes" '"plaintextNotes"'

finish
