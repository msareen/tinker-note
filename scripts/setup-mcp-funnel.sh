#!/usr/bin/env bash
# setup-mcp-funnel.sh — Expose the standalone MCP server at https://<host>/mcp via Tailscale Funnel.
# The MCP server (mcp/) is a separate process from the Next.js app; this maps only the
# /mcp path to it and leaves everything else on the app's own funnel (setup-funnel.sh).
# Idempotent: safe to run multiple times.
# Prerequisite: Tailscale connected (setup-tailscale.sh) and the app funnel enabled (setup-funnel.sh).
#
# Usage: bash scripts/setup-mcp-funnel.sh [MCP_PORT]   (default 3100)

set -euo pipefail

MCP_PORT="${1:-3100}"
if ! [[ "$MCP_PORT" =~ ^[0-9]+$ ]] || [ "$MCP_PORT" -lt 1 ] || [ "$MCP_PORT" -gt 65535 ]; then
  echo "ERROR: MCP port must be a number between 1 and 65535 (got: $MCP_PORT)"
  exit 1
fi

if ! command -v tailscale &>/dev/null; then
  echo "ERROR: Tailscale is not installed. Run setup-tailscale.sh first."
  exit 1
fi

TAILSCALE_STATUS=$(tailscale status --json 2>/dev/null \
  | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('BackendState',''))" \
  2>/dev/null || echo "")
if [ "$TAILSCALE_STATUS" != "Running" ]; then
  echo "ERROR: Tailscale is not connected. Run setup-tailscale.sh first."
  exit 1
fi

TAILSCALE_FQDN=$(tailscale status --json 2>/dev/null \
  | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('Self',{}).get('DNSName','').rstrip('.'))" \
  2>/dev/null || echo "")

if [ -z "$TAILSCALE_FQDN" ]; then
  echo "ERROR: Could not determine Tailscale DNS name. Is Tailscale connected and MagicDNS enabled?"
  exit 1
fi

echo "Mapping https://$TAILSCALE_FQDN/mcp -> http://127.0.0.1:$MCP_PORT ..."
# The MCP server accepts the endpoint at both /mcp and / (a path-mapping proxy may strip the prefix).
sudo tailscale funnel --bg --set-path /mcp "http://127.0.0.1:$MCP_PORT"

echo ""
tailscale funnel status

echo ""
echo "================================================================"
echo "  MCP endpoint: https://$TAILSCALE_FQDN/mcp"
echo ""
echo "  1. Optional — show this URL in Settings → MCP:"
echo "       MCP_PUBLIC_URL=https://$TAILSCALE_FQDN/mcp   (in .env.local)"
echo "  2. Start/restart it:  bun run pm2:update   (or: bun run mcp:build && bun run mcp:pm2)"
echo "  3. Clients send:  Authorization: Bearer <tnk_ API key>"
echo "================================================================"
