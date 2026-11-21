# Tailscale Funnel Setup — Server-Side Manual Steps

This document covers the manual configuration steps required on the Tailscale admin console and Google Cloud Console when exposing the app via Tailscale Funnel. The automated scripts handle installation and activation.

## Which tunnel should I use?

**Tailscale** is required for secure local network access (access from your own devices without exposing anything publicly). The scripts below handle setup.

| | Tailscale Funnel | Cloudflare Tunnel |
|---|---|---|
| **Local access** | ✅ (Tailscale core) | ❌ |
| **Public internet** | ✅ | ✅ |
| **Custom domain** | ❌ (subdomain of your Tailnet) | ✅ (your own domain) |
| **DDoS protection** | ❌ | ✅ |
| **Cost** | Free | Free |
| **Setup complexity** | Low | Medium |

**Recommendation:** Tailscale Funnel suits most personal use cases — quick to set up, no domain needed. If you want a custom domain (e.g. `notes.yourdomain.com`) and DDoS protection, use Cloudflare Tunnel instead — see `docs/setup-cloudflair-tunnel.md`.

## Scripts

Run these on the Raspberry Pi in order:

```bash
# 1. Install Tailscale and connect to your Tailnet
bash scripts/setup-tailscale.sh

# 2. Enable Funnel (exposes port 3000 publicly)
bash scripts/setup-funnel.sh

# 3. Optional: also expose the standalone MCP server at /mcp (port 3100)
bash scripts/setup-mcp-funnel.sh
```

Step 3 maps only the `/mcp` path to the MCP process; the app keeps serving everything else. See [mcp-server.md](mcp-server.md).

## Manual Steps (Tailscale Admin Console)

These steps cannot be automated and must be done in the browser.

### 1. Enable MagicDNS and HTTPS Certificates

1. Go to https://login.tailscale.com/admin/dns
2. Enable **MagicDNS** (required for Funnel)
3. Enable **HTTPS Certificates**

### 2. Configure Funnel ACL

1. Go to https://login.tailscale.com/admin/acls
2. Add a `nodeAttrs` entry granting Funnel permission to your Pi's Tailscale IP:

```json
"nodeAttrs": [
  {
    "target": ["<your-pi-tailscale-ip>"],
    "attr":   ["funnel"]
  }
]
```

Find your Pi's Tailscale IP with: `tailscale ip -4`

> Scoping to a specific IP is more secure than `autogroup:member` (which grants Funnel to every device on your Tailnet).

## Authentication Setup

Google OAuth and environment variable configuration are covered in the auth feature spec:
- **Full details:** `feature/feature.auth.md`
- **Google Cloud Console setup:** OAuth client ID, redirect URIs
- **Environment variables:** `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`

After auth is configured, restart the app:

```bash
npm run pm2:restart
```

## Verification

Open a browser on any device (without Tailscale installed) and visit your Funnel URL. You should see a valid HTTPS padlock and the app loading.

## Funnel Management

```bash
# Check status
tailscale funnel status

# Stop funnel
sudo tailscale funnel --https=443 off

# Restart funnel
sudo tailscale funnel --bg 3000
```

## Architecture

```
Public Internet
      |
Tailscale's servers  (TLS terminated here)
      |  encrypted tunnel
Raspberry Pi  (your machine on Tailnet)
      |
Next.js on :3000  (managed by PM2)
```

PM2, Tailscale daemon, and Funnel config all persist across reboots independently.
