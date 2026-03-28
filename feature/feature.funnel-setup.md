# Tailscale Funnel Setup Guide

> **Assumption:** Your Next.js app is already running on your Raspberry Pi via Node.js and PM2, and Tailscale is installed and connected. This guide covers enabling Tailscale Funnel to expose your app publicly.

---

## Which tunnel should I use?

**Tailscale** (installed via `scripts/setup-tailscale.sh`) is required for secure local network access — it lets your devices reach the Pi without any public exposure.

For public internet access, you have two options:

| | Tailscale Funnel | Cloudflare Tunnel |
|---|---|---|
| **Public internet** | ✅ | ✅ |
| **Custom domain** | ❌ | ✅ |
| **DDoS protection** | ❌ | ✅ |
| **Cost** | Free | Free |
| **Setup complexity** | Low (2 scripts) | Medium (manual steps) |

**Tailscale Funnel** suits most personal use cases — no domain needed, minimal setup. If you want a custom domain and DDoS protection, use **Cloudflare Tunnel** instead — see `docs/setup-cloudflair-tunnel.md`.

---

## What is Tailscale Funnel?

Tailscale Funnel lets you expose a local service on your Pi to the public internet — without a static IP, port forwarding, or a reverse proxy. TLS is handled automatically by Tailscale.

```
Public Internet
      |
Tailscale's servers  (TLS terminated here)
      |  encrypted tunnel
Raspberry Pi  (your machine on Tailnet)
      |
Next.js on :3000  (managed by PM2)
```

---

## Quick Start (Scripts)

Two idempotent scripts automate the installation and activation:

```bash
# Step 1 — Install Tailscale and connect to your Tailnet
bash scripts/setup-tailscale.sh

# Step 2 — Enable Funnel (exposes port 3000 publicly)
bash scripts/setup-funnel.sh
```

The scripts handle:
- Installing Tailscale if not already present
- Enabling and starting the `tailscaled` systemd service
- Authenticating the Pi to your Tailnet (interactive — prints an auth URL)
- Activating Funnel in the background (`--bg`, persists across reboots)
- Printing your public Funnel URL and remaining manual steps

---

## Manual Steps (Cannot Be Scripted)

These require browser access to admin consoles. Full details in `docs/tailscale-funnel-setup.md`.

### 1. Tailscale Admin — Enable HTTPS and Funnel ACL

1. Go to [Tailscale DNS settings](https://login.tailscale.com/admin/dns)
2. Enable **MagicDNS** and **HTTPS Certificates**
3. Go to [Tailscale ACL editor](https://login.tailscale.com/admin/acls) and add Funnel permission for your Pi's IP:

```json
"nodeAttrs": [
  {
    "target": ["<your-pi-tailscale-ip>"],
    "attr":   ["funnel"]
  }
]
```

Find your Pi's Tailscale IP: `tailscale ip -4` (always starts with `100.`)

> Scoping to a specific IP is more secure than `autogroup:member`.

### 2. Update `.env.local` and Google OAuth

See `feature/feature.auth.md` for full authentication setup including:
- Google Cloud Console OAuth configuration
- Environment variables (`NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `GOOGLE_CLIENT_ID`, etc.)
- Whitelist configuration (`ALLOWED_USERS`)

After updating `.env.local`, restart:

```bash
npm run pm2:restart
```

---

## Verification

Open a browser on any device (without Tailscale) and visit your Funnel URL. You should see:
- A valid HTTPS padlock (cert issued by Tailscale / Let's Encrypt)
- Your Next.js app loading
- Google login working correctly

---

## Funnel Management Commands

```bash
tailscale funnel status              # Check status
tailscale serve status               # View serve config
sudo tailscale funnel --https=443 off  # Stop funnel
sudo tailscale funnel --bg 3000      # Restart funnel
```

---

## Reboot Resilience

| Service | Auto-restart on reboot |
|---|---|
| Next.js app | PM2 (`pm2 startup` + `pm2 save`) |
| Tailscale daemon | systemd (installed automatically) |
| Funnel config | Persisted by `--bg` flag |

---

## Troubleshooting

| Issue | Fix |
|---|---|
| Funnel URL not reachable | Check `tailscale funnel status` — Funnel must show active |
| TLS cert error in browser | Ensure HTTPS Certificates are enabled in Tailscale admin |
| Google login redirect fails | Verify redirect URI in Google Cloud Console matches your Funnel URL exactly |
| App not responding | Check `pm2 status` and `pm2 logs note-viewer` on the Pi |
| Funnel stopped after reboot | Re-run `bash scripts/setup-funnel.sh` |

---

## Notes

- Your Funnel URL is tied to your Pi's Tailscale machine name. Renaming the machine will change the URL.
- For a custom domain with DDoS protection, switch to Cloudflare Tunnel — see `docs/setup-cloudflair-tunnel.md`.
- **Authentication must be implemented before enabling Funnel in production** — see `feature/feature.auth.md`.
