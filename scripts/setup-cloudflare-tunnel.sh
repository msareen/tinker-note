#!/usr/bin/env bash
# setup-cloudflare-tunnel.sh — Install OR update a Cloudflare Tunnel for tinker-note (app + MCP).
#
# Idempotent. Each run does only what is missing:
#   - cloudflared not installed      -> installs it (apt, Cloudflare's repo)
#   - not logged in to Cloudflare    -> runs `cloudflared tunnel login` (interactive, once)
#   - tunnel doesn't exist           -> creates it
#   - always                         -> (re)writes /etc/cloudflared/config.yml from the settings below,
#                                       so changing a port or toggling MCP is "run it again"
#   - DNS / systemd service          -> routes the hostname, installs + restarts the service
#
# The generated ingress routes  https://<host>/mcp  -> the MCP server (default port 3100)
# and everything else          -> the app (default port 3000). The /mcp rule must come first
# (first match wins), which this script guarantees.
#
# Usage:
#   bash scripts/setup-cloudflare-tunnel.sh <hostname> [options]
#   bash scripts/setup-cloudflare-tunnel.sh            # update: hostname and tunnel are read from the existing config
#
# Run it as your normal user (not `sudo bash ...`): Cloudflare login state lives in ~/.cloudflared,
# and the script calls sudo itself only where it needs to.
#
# Options:
#   --app-port N       port the app listens on          (default 3000)
#   --mcp-port N       port the MCP server listens on   (default 3100)
#   --no-mcp           don't route /mcp (app only)
#   --tunnel-name NAME tunnel to use/create             (default: the one in the existing config, else tinkernote)
#   --dry-run          print what would be written; change nothing (no sudo, no cloudflared needed)
#   -h, --help         show this help
#
# Note: any hand-written ingress rules in the existing config are replaced. The old file is
# backed up next to it (config.yml.bak.<timestamp>) and a diff is printed.

set -euo pipefail

CONFIG_DIR="${CLOUDFLARED_CONFIG_DIR:-/etc/cloudflared}"
CONFIG_FILE="$CONFIG_DIR/config.yml"

HOSTNAME_ARG=""
APP_PORT=3000
MCP_PORT=3100
WITH_MCP=1
TUNNEL_NAME=""
DRY_RUN=0

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }
die() { echo "ERROR: $*" >&2; exit 1; }
info() { echo "==> $*"; }

# -- Parse arguments ----------------------------------------------------------

while [ $# -gt 0 ]; do
  case "$1" in
    --app-port)    APP_PORT="${2:?--app-port needs a value}"; shift 2 ;;
    --mcp-port)    MCP_PORT="${2:?--mcp-port needs a value}"; shift 2 ;;
    --tunnel-name) TUNNEL_NAME="${2:?--tunnel-name needs a value}"; shift 2 ;;
    --no-mcp)      WITH_MCP=0; shift ;;
    --dry-run)     DRY_RUN=1; shift ;;
    -h|--help)     usage; exit 0 ;;
    -*)            die "unknown option: $1 (see --help)" ;;
    *)             [ -z "$HOSTNAME_ARG" ] || die "unexpected argument: $1"; HOSTNAME_ARG="$1"; shift ;;
  esac
done

for p in "$APP_PORT" "$MCP_PORT"; do
  [[ "$p" =~ ^[0-9]+$ ]] && [ "$p" -ge 1 ] && [ "$p" -le 65535 ] || die "invalid port: $p"
done
[ -z "$TUNNEL_NAME" ] || [[ "$TUNNEL_NAME" =~ ^[A-Za-z0-9._-]+$ ]] || die "invalid tunnel name: $TUNNEL_NAME"

if [ "$DRY_RUN" -eq 0 ] && [ "$(id -u)" -eq 0 ] && [ -n "${SUDO_USER:-}" ]; then
  die "run this as your normal user, not with sudo — Cloudflare login (~/.cloudflared) belongs to that user; the script uses sudo itself where needed"
fi

SUDO=""
if [ "$DRY_RUN" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then
  command -v sudo >/dev/null 2>&1 || die "sudo is required (or run as root)"
  SUDO="sudo"
fi

# Reads the existing config even if it is root-only (mode 600). Prints nothing if absent.
read_config() {
  if [ -r "$CONFIG_FILE" ]; then cat "$CONFIG_FILE"
  elif [ -n "$SUDO" ] && $SUDO test -f "$CONFIG_FILE"; then $SUDO cat "$CONFIG_FILE"
  fi
}
EXISTING_CONFIG="$(read_config 2>/dev/null || true)"

# -- Hostname: argument, else the one already in the config ---------------------

HOSTNAME_VALUE="$HOSTNAME_ARG"
if [ -z "$HOSTNAME_VALUE" ] && [ -n "$EXISTING_CONFIG" ]; then
  HOSTNAME_VALUE=$(printf '%s\n' "$EXISTING_CONFIG" | sed -n 's/^[[:space:]]*-[[:space:]]*hostname:[[:space:]]*//p' | head -n1 | tr -d '[:space:]"')
  if [ -n "$HOSTNAME_VALUE" ]; then info "Using hostname from existing config: $HOSTNAME_VALUE"; fi
fi

# Keep using the tunnel the existing config already points at (name or UUID), so an update run
# never silently switches the service to a new tunnel that DNS doesn't route to.
if [ -z "$TUNNEL_NAME" ] && [ -n "$EXISTING_CONFIG" ]; then
  TUNNEL_NAME=$(printf '%s\n' "$EXISTING_CONFIG" | sed -n 's/^tunnel:[[:space:]]*//p' | head -n1 | tr -d '[:space:]"')
  if [ -n "$TUNNEL_NAME" ]; then
    [[ "$TUNNEL_NAME" =~ ^[A-Za-z0-9._-]+$ ]] || die "unexpected tunnel value in $CONFIG_FILE: $TUNNEL_NAME"
    info "Using tunnel from existing config: $TUNNEL_NAME"
  fi
fi
TUNNEL_NAME="${TUNNEL_NAME:-tinkernote}"
[ -n "$HOSTNAME_VALUE" ] || die "hostname required for a first run, e.g.  bash $0 notes.example.com"
[[ "$HOSTNAME_VALUE" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "invalid hostname: $HOSTNAME_VALUE"

# -- Render the config (pure function of the settings; used by dry-run too) ---------

render_config() {
  local tunnel_id="$1" creds_file="$2"
  echo "# Managed by scripts/setup-cloudflare-tunnel.sh — re-run the script to change it."
  echo "tunnel: $tunnel_id"
  echo "credentials-file: $creds_file"
  echo ""
  echo "ingress:"
  if [ "$WITH_MCP" -eq 1 ]; then
    echo "  - hostname: $HOSTNAME_VALUE"
    echo "    path: ^/mcp(/|\$)"
    echo "    service: http://localhost:$MCP_PORT"
  fi
  echo "  - hostname: $HOSTNAME_VALUE"
  echo "    service: http://localhost:$APP_PORT"
  echo "  - service: http_status:404"
}

if [ "$DRY_RUN" -eq 1 ]; then
  info "Dry run — would write $CONFIG_FILE:"
  echo ""
  render_config "<TUNNEL_ID>" "$CONFIG_DIR/<TUNNEL_ID>.json"
  echo ""
  info "Would also: install cloudflared if missing, log in / create tunnel '$TUNNEL_NAME' if needed,"
  info "route DNS for $HOSTNAME_VALUE, and install + restart the cloudflared service."
  exit 0
fi

# -- 1. Install cloudflared if missing ------------------------------------------------

if command -v cloudflared >/dev/null 2>&1; then
  info "cloudflared already installed: $(cloudflared --version 2>&1 | head -n1)"
else
  command -v apt-get >/dev/null 2>&1 || die "cloudflared is not installed and this script only knows apt. Install it manually: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/"
  info "Installing cloudflared from Cloudflare's apt repository..."
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | $SUDO tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
  echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \
    | $SUDO tee /etc/apt/sources.list.d/cloudflared.list >/dev/null
  $SUDO apt-get update -y
  $SUDO apt-get install -y cloudflared
fi

# -- 2. Log in to Cloudflare if needed ---------------------------------------------

# `tunnel login` stores cert.pem under the invoking user's home, not root's.
USER_CF_DIR="${HOME}/.cloudflared"
if [ ! -f "$USER_CF_DIR/cert.pem" ]; then
  info "Not logged in to Cloudflare. Open the URL below in a browser, pick your domain and authorize:"
  cloudflared tunnel login
  [ -f "$USER_CF_DIR/cert.pem" ] || die "login did not produce $USER_CF_DIR/cert.pem"
fi

# -- 3. Find or create the tunnel -------------------------------------------------------

tunnel_id_for() {
  # Prints the id of an existing tunnel whose name or id is $1, or nothing.
  local re="${1//./\\.}" # names may contain dots; match them literally
  cloudflared tunnel list --output json 2>/dev/null \
    | tr -d '\n' | tr '{' '\n' | grep -E "\"(name|id)\": *\"$re\"" | sed -n 's/.*"id": *"\([^"]*\)".*/\1/p' | head -n1 || true
}

TUNNEL_CREATED=0
TUNNEL_ID="$(tunnel_id_for "$TUNNEL_NAME")"
if [ -n "$TUNNEL_ID" ]; then
  info "Tunnel '$TUNNEL_NAME' exists ($TUNNEL_ID)"
else
  info "Creating tunnel '$TUNNEL_NAME'..."
  cloudflared tunnel create "$TUNNEL_NAME"
  TUNNEL_ID="$(tunnel_id_for "$TUNNEL_NAME")"
  TUNNEL_CREATED=1
fi
[ -n "$TUNNEL_ID" ] || die "could not determine the id of tunnel '$TUNNEL_NAME'"

CREDS_SRC="$USER_CF_DIR/$TUNNEL_ID.json"
CREDS_DST="$CONFIG_DIR/$TUNNEL_ID.json"
if [ ! -f "$CREDS_DST" ]; then
  [ -f "$CREDS_SRC" ] || die "tunnel credentials not found at $CREDS_SRC (a tunnel created on another machine can't be reused here — delete it with 'cloudflared tunnel delete $TUNNEL_NAME' or pick --tunnel-name)"
fi

# -- 4. Route DNS (before touching the config, so a failure leaves the running setup alone) ------

info "Routing DNS $HOSTNAME_VALUE -> tunnel '$TUNNEL_NAME'..."
if ! DNS_OUT="$(cloudflared tunnel route dns "$TUNNEL_NAME" "$HOSTNAME_VALUE" 2>&1)"; then
  if echo "$DNS_OUT" | grep -qi "already exists"; then
    if [ "$TUNNEL_CREATED" -eq 1 ]; then
      # The record belongs to some other tunnel; switching the service to this new one would
      # take the site down. Stop before changing anything.
      die "a DNS record for $HOSTNAME_VALUE already exists and points elsewhere. Delete it in the Cloudflare dashboard (DNS → Records) and re-run, or pass --tunnel-name <the tunnel it points to>. Config and service were left unchanged."
    fi
    echo "    DNS record already exists — leaving it (if it points at another tunnel, delete it in the"
    echo "    Cloudflare dashboard under DNS → Records and re-run)."
  else
    echo "$DNS_OUT" >&2
    die "could not route DNS"
  fi
else
  echo "    $DNS_OUT"
fi

# -- 5. Write /etc/cloudflared/config.yml (backup + diff when it changes) -------------------

$SUDO mkdir -p "$CONFIG_DIR"
[ -f "$CREDS_DST" ] || { $SUDO cp "$CREDS_SRC" "$CREDS_DST"; $SUDO chmod 600 "$CREDS_DST"; }

NEW_CONFIG="$(mktemp)"
trap 'rm -f "$NEW_CONFIG"' EXIT
render_config "$TUNNEL_ID" "$CREDS_DST" > "$NEW_CONFIG"

CONFIG_CHANGED=0
if [ -n "$EXISTING_CONFIG" ] && [ "$EXISTING_CONFIG" = "$(cat "$NEW_CONFIG")" ]; then
  info "$CONFIG_FILE is already up to date"
else
  if [ -n "$EXISTING_CONFIG" ]; then
    BACKUP="$CONFIG_FILE.bak.$(date +%Y%m%d%H%M%S)"
    $SUDO cp -p "$CONFIG_FILE" "$BACKUP"
    info "Backed up existing config to $BACKUP; changes:"
    diff -u <(printf '%s\n' "$EXISTING_CONFIG") "$NEW_CONFIG" || true
  fi
  $SUDO install -m 644 "$NEW_CONFIG" "$CONFIG_FILE"
  CONFIG_CHANGED=1
  info "Wrote $CONFIG_FILE"
fi

# -- 6. Install/restart the service -----------------------------------------------------------

if systemctl list-unit-files cloudflared.service >/dev/null 2>&1 && systemctl cat cloudflared.service >/dev/null 2>&1; then
  if [ "$CONFIG_CHANGED" -eq 1 ] || ! systemctl is-active --quiet cloudflared; then
    info "Restarting cloudflared..."
    $SUDO systemctl enable cloudflared >/dev/null 2>&1 || true
    $SUDO systemctl restart cloudflared
  else
    info "cloudflared is running and the config is unchanged — nothing to restart"
  fi
else
  info "Installing the cloudflared service..."
  $SUDO cloudflared --config "$CONFIG_FILE" service install # enables and starts the unit
fi

# -- 7. Verify ---------------------------------------------------------------------------------

sleep 3
echo ""
info "Checking https://$HOSTNAME_VALUE ..."
code() { curl -s -o /dev/null -m 15 -w '%{http_code}' "$@" 2>/dev/null || echo "---"; }
echo "    /      -> HTTP $(code "https://$HOSTNAME_VALUE/")   (the app)"
if [ "$WITH_MCP" -eq 1 ]; then
  echo "    /mcp   -> HTTP $(code "https://$HOSTNAME_VALUE/mcp")   (MCP server; 405 = reached it, 502 = MCP process not running)"
fi

echo ""
echo "================================================================"
echo "  Tunnel '$TUNNEL_NAME' is set up for https://$HOSTNAME_VALUE"
echo "    /      -> http://localhost:$APP_PORT"
if [ "$WITH_MCP" -eq 1 ]; then echo "    /mcp   -> http://localhost:$MCP_PORT"; fi
echo ""
echo "  Next:"
echo "    - Cloudflare dashboard -> SSL/TLS -> Overview: set mode to Full"
if [ "$WITH_MCP" -eq 1 ]; then echo "    - Start the MCP server:  bun run pm2:update   (optional: MCP_PUBLIC_URL=https://$HOSTNAME_VALUE/mcp in .env.local)"; fi
if [ "$WITH_MCP" -eq 1 ]; then echo "    - If you use Cloudflare Access / bot protection, exclude /mcp"; fi
echo "    - Set NEXTAUTH_URL=https://$HOSTNAME_VALUE in .env.local if you haven't"
echo "================================================================"
