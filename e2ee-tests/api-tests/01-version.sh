#!/usr/bin/env bash
# Smoke: server is up and advertises the e2ee capability.
# Precondition: throwaway server running (see lib.sh). Any state.
. "$(dirname "$0")/lib.sh"
echo "== 01 version =="

req GET /api/version
expect_status "GET /api/version" 200
expect_body_contains "advertises e2ee-v1" "e2ee-v1"

finish
