#!/usr/bin/env bash
# setup-tailscale.sh — Install and connect Tailscale on Raspberry Pi
# Idempotent: safe to run multiple times.
#
# Usage: bash scripts/setup-tailscale.sh

set -euo pipefail

echo "Setting up Tailscale..."

# -- 1. Install ----------------------------------------------------------------

if command -v tailscale &>/dev/null; then
  echo "Tailscale already installed: $(tailscale version | head -1)"
else
  echo "Installing Tailscale via official install script..."
  curl -fsSL https://tailscale.com/install.sh | sh
  echo "Tailscale installed"
fi

# -- 2. Enable and start systemd service --------------------------------------

echo "Enabling tailscaled service..."
sudo systemctl enable tailscaled
sudo systemctl start tailscaled

# -- 3. Authenticate / bring up the interface ----------------------------------

TAILSCALE_STATUS=$(tailscale status --json 2>/dev/null \
  | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('BackendState',''))" \
  2>/dev/null || echo "")

if [ "$TAILSCALE_STATUS" = "Running" ]; then
  echo "Tailscale is already connected"
else
  echo ""
  echo "Running 'tailscale up' — a browser auth URL will appear below."
  echo "Open it on any device to authenticate this Pi."
  echo ""
  sudo tailscale up
fi

# -- 4. Print Tailscale IP -----------------------------------------------------

TAILSCALE_IP=$(tailscale ip -4 2>/dev/null || echo "not yet assigned")

echo ""
echo "================================================================"
echo "  Pi Device Tailscale IP: $TAILSCALE_IP"
echo ""
echo "  Next steps:"
echo "    1. Install Tailscale on your Mac:  https://tailscale.com/download/mac"
echo "    2. Install Tailscale on iPhone:    https://tailscale.com/download/ios"
echo "    3. Sign in with the same account on all devices"
echo ""
echo "  You can then reach this device at: $TAILSCALE_IP"
echo "================================================================"
