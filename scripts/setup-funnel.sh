#!/usr/bin/env bash
# setup-funnel.sh — Enable Tailscale Funnel for the Next.js app
# Idempotent: safe to run multiple times.
# Prerequisite: Tailscale must be installed and connected (run setup-tailscale.sh first).
#
# Usage: bash scripts/setup-funnel.sh

set -euo pipefail

APP_PORT="${1:-3000}"

# -- 1. Verify Tailscale is running -------------------------------------------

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

echo "Tailscale is connected."

# -- 2. Get machine name and Tailscale IP --------------------------------------

TAILSCALE_IP=$(tailscale ip -4 2>/dev/null || echo "")
TAILSCALE_FQDN=$(tailscale status --json 2>/dev/null \
  | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('Self',{}).get('DNSName','').rstrip('.'))" \
  2>/dev/null || echo "")

if [ -z "$TAILSCALE_FQDN" ]; then
  echo "ERROR: Could not determine Tailscale DNS name. Is MagicDNS enabled?"
  exit 1
fi

echo "Machine FQDN: $TAILSCALE_FQDN"
echo "Tailscale IP:  $TAILSCALE_IP"

# -- 3. Enable Funnel ---------------------------------------------------------

echo ""
echo "Enabling Tailscale Funnel on port $APP_PORT..."
sudo tailscale funnel --bg "$APP_PORT"

echo ""
echo "Verifying Funnel status..."
tailscale funnel status

# -- 4. Print summary and next steps ------------------------------------------

FUNNEL_URL="https://$TAILSCALE_FQDN"

echo ""
echo "================================================================"
echo "  Funnel is active!"
echo "  Public URL: $FUNNEL_URL"
echo ""
echo "  Manual steps remaining (see docs/tailscale-funnel-setup.md):"
echo ""
echo "  1. Update .env.local:"
echo "       NEXTAUTH_URL=$FUNNEL_URL"
echo ""
echo "  2. Add Google OAuth redirect URI:"
echo "       $FUNNEL_URL/api/auth/callback/google"
echo ""
echo "  3. Restart the app:"
echo "       npm run pm2:restart"
echo ""
echo "  4. If Funnel ACL is not yet configured, add to Tailscale ACL:"
echo "       \"nodeAttrs\": [{ \"target\": [\"$TAILSCALE_IP\"], \"attr\": [\"funnel\"] }]"
echo "================================================================"
