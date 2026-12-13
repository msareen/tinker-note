# Setting Up Cloudflare Tunnel on Raspberry Pi

> **Goal:** Expose a locally running service (e.g. the app on port 3000) to the public internet via your custom domain — with valid HTTPS, DDoS protection, and your Pi's IP fully hidden.

---

## Quick path — one script

`scripts/setup-cloudflare-tunnel.sh` does Steps 1–4, 6 and 8 below for you, and is safe to re-run. Run it as your normal user, not with `sudo` — it calls `sudo` itself where needed:

```bash
# First run (installs cloudflared, logs in, creates the tunnel, routes DNS, installs the service)
bash scripts/setup-cloudflare-tunnel.sh yourdomain.com

# Later runs update the settings only — e.g. after changing a port; the hostname is read from the existing config
bash scripts/setup-cloudflare-tunnel.sh --app-port 3001

bash scripts/setup-cloudflare-tunnel.sh yourdomain.com --dry-run   # print the config, change nothing
```

Options: `--app-port N` (3000), `--tunnel-name NAME` (`tinkernote`), `--dry-run`.

Each run only does what is missing: it installs `cloudflared` if absent, runs `cloudflared tunnel login` (interactive, once) if you aren't logged in, creates the tunnel if it doesn't exist, and rewrites `/etc/cloudflared/config.yml` to route the hostname to the app. On an update run it keeps the hostname **and the tunnel** from the existing config (pass `--tunnel-name` to switch). DNS is routed before the config is touched: if a record for the hostname already points at a different tunnel, a freshly created tunnel is not switched in — the script stops with the config and service unchanged, and you remove the old record (Step 5) and re-run. If the config changes, the old file is backed up (`config.yml.bak.<timestamp>`), a diff is printed, and the service is restarted. Hand-written ingress rules are replaced, so keep extras elsewhere or edit the generated file after each run. It needs a Debian/Ubuntu/Raspberry Pi OS system (apt) and `sudo`. Afterwards, do Steps 9–10 (SSL mode, proxied DNS) in the Cloudflare dashboard — those can't be scripted from here — and set `NEXTAUTH_URL=https://yourdomain.com` in `.env.local`. The script skips Step 7's foreground test; it checks the result with `curl` instead.

There is no `/mcp` route: the MCP server runs on each user's own machine (`tinkernote mcp`, set up with `tinkernote install`), so the vault key never reaches this server. Re-running the script removes a `/mcp` rule written by an older version.

The manual steps below explain what the script does, and remain the way to do it on other systems.

---

## Prerequisites

- A Raspberry Pi running your service locally (e.g. `http://localhost:3000`)
- A domain registered and DNS managed by Cloudflare
- SSH access to your Pi

---

## Step 0 — Disable Tailscale Funnel (if you had it set up)

If you were previously using Tailscale Funnel to expose your service, disable it first to avoid conflicts.

```bash
# Check current funnel status
sudo tailscale funnel status

# Reset everything (serve + funnel)
sudo tailscale serve reset

# Verify it's gone
sudo tailscale funnel status
```

You should see no active funnel routes after this. Tailscale itself can stay installed and running — only the Funnel is disabled.

---

## Step 1 — Install cloudflared on your Pi

```bash
curl -L https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg > /dev/null

echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list

sudo apt update && sudo apt install cloudflared -y
```

Verify installation:

```bash
cloudflared --version
```

---

## Step 2 — Authenticate with your Cloudflare account

```bash
cloudflared tunnel login
```

This prints a URL. Open it in your browser, select your domain, and authorize. A `cert.pem` file is saved automatically to `~/.cloudflared/`.

---

## Step 3 — Create a tunnel

```bash
cloudflared tunnel create tinkernote
```

Output will look like:

```
Created tunnel tinkernote with id 00000000-0000-0000-0000-000000000000
```

Copy the tunnel ID — you'll need it in the next step.

---

## Step 4 — Create the config file

```bash
nano ~/.cloudflared/config.yml
```

Paste the following (replace `YOUR_TUNNEL_ID` and `YOUR_USERNAME`):

```yaml
tunnel: YOUR_TUNNEL_ID
credentials-file: /home/YOUR_USERNAME/.cloudflared/YOUR_TUNNEL_ID.json

ingress:
  - hostname: yourdomain.com
    service: http://localhost:3000
  - service: http_status:404
```

**Example for this setup:**

```yaml
tunnel: 00000000-0000-0000-0000-000000000000
credentials-file: /home/pi/.cloudflared/00000000-0000-0000-0000-000000000000.json

ingress:
  - hostname: tinkernote.in
    service: http://localhost:3000
  - service: http_status:404
```

> Make sure `credentials-file` uses the correct home directory for your user. Run `pwd` if unsure.

Save with `Ctrl+X` → `Y` → `Enter`.

---

## Step 5 — Remove conflicting DNS records

If you had a previous CNAME or A record for your domain (e.g. pointing to a Tailscale Funnel URL), delete it first.

Go to **Cloudflare dashboard** → your domain → **DNS** → **Records** → delete any existing record for `@` or your domain root.

---

## Step 6 — Route DNS to the tunnel

```bash
cloudflared tunnel route dns tinkernote tinkernote.in
```

Expected output:

```
Added CNAME tinkernote.in which will route to this tunnel.
```

This automatically adds a CNAME record in Cloudflare DNS. No manual DNS editing needed.

---

## Step 7 — Test manually

Run the tunnel in the foreground to confirm it works before installing as a service:

```bash
cloudflared tunnel run tinkernote
```

You should see lines like:

```
Registered tunnel connection connIndex=0 ... location=blr02 protocol=quic
```

Open `https://yourdomain.com` in your browser. If it loads, proceed to the next step. Press `Ctrl+C` to stop.

---

## Step 8 — Install as a system service

This ensures the tunnel starts automatically on every reboot:

```bash
sudo cloudflared service install
sudo systemctl enable cloudflared
sudo systemctl start cloudflared
```

Check it's running:

```bash
sudo systemctl status cloudflared
```

You should see `active (running)`.

---

## Step 8b — Tell the app it is behind Cloudflare (`TRUST_PROXY`)

Behind the tunnel every request reaches the app from `cloudflared` on loopback, so without help the rate limiter sees **one** client for the whole internet. Set, in the app's environment (`.env.local`, or `bun run setup`):

```
TRUST_PROXY=cloudflare
```

The app then takes the client address from Cloudflare's `CF-Connecting-IP` header. Only do this when the app cannot be reached except through the tunnel (bind it to loopback, or firewall the port); on a directly reachable listener a client could forge the header. Other values: `TRUST_PROXY=<n>` trusts `n` proxies in `X-Forwarded-For` (the n-th address from the right); unset or `none` uses the socket address and ignores forwarded headers. To keep the app off every other route, set `HOSTNAME_BIND=127.0.0.1` too (the default is `0.0.0.0`). `bun run setup` asks for `TRUST_PROXY` (step 9 of 10). Restart the app after changing either (`bun run pm2:restart`).

## Step 9 — Set SSL mode in Cloudflare

Go to **Cloudflare dashboard** → your domain → **SSL/TLS** → **Overview** → set to **Full**.

---

## Step 10 — Verify DNS record is proxied

Go to **Cloudflare dashboard** → **DNS** → **Records**.

Confirm the CNAME record for your domain shows the **orange cloud ☁️** (Proxied). If it's grey, click Edit and toggle Proxied on.

This is what gives you DDoS protection and hides your Pi's IP.

---

## What you get

| Feature | Status |
|---|---|
| `https://yourdomain.com` with valid cert | ✅ |
| All paths (`/editor`, `/blog`, etc.) work | ✅ |
| Pi's IP fully hidden | ✅ |
| DDoS protection | ✅ |
| Auto-starts on reboot | ✅ |
| Cost | Free |

---

## Remote MCP through the tunnel

ChatGPT connects to the app's public HTTPS URL at `/mcp`. See [ChatGPT through Cloudflare Tunnel](mcp-server.md#chatgpt-through-cloudflare-tunnel) for the Pi service setup, public endpoint checks, and how to diagnose a Cloudflare Bot Fight Mode challenge during OAuth registration.

## Useful commands

```bash
# Check tunnel status
cloudflared tunnel list
cloudflared tunnel info tinkernote

# View logs
sudo journalctl -u cloudflared -f

# Restart tunnel service
sudo systemctl restart cloudflared

# Stop tunnel service
sudo systemctl stop cloudflared
```

---

## Troubleshooting

**`credentials-file doesn't exist` error**
Check your username with `whoami` and make sure the path in `config.yml` matches.

**`Failed to create record — host already exists` error**
Delete the existing DNS record for your domain in Cloudflare dashboard, then re-run `cloudflared tunnel route dns`.

**Site loads but shows wrong content**
Check the `service` line in `config.yml` points to the correct port your app runs on.

**Tunnel not starting after reboot**
Run `sudo systemctl status cloudflared` to see logs, and ensure `sudo systemctl enable cloudflared` was run.

**`sudo cloudflared service install` — Cannot determine default configuration path**
The service installer looks for config in system paths, not your home directory. Fix by copying your config and credentials to `/etc/cloudflared/`:

```bash
sudo mkdir -p /etc/cloudflared
sudo cp ~/.cloudflared/config.yml /etc/cloudflared/config.yml
sudo cp ~/.cloudflared/YOUR_TUNNEL_ID.json /etc/cloudflared/
```

Then update the `credentials-file` path inside the copied config:

```bash
sudo nano /etc/cloudflared/config.yml
```

Change the line to:

```yaml
credentials-file: /etc/cloudflared/YOUR_TUNNEL_ID.json
```

Save, then install and start the service:

```bash
sudo cloudflared service install
sudo systemctl enable cloudflared
sudo systemctl start cloudflared
sudo systemctl status cloudflared
```
